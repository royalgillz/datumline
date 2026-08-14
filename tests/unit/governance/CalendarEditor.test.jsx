// App-level tests for the calendar proposal Sheet,
// src/governance/CalendarEditor.jsx, opened from the SLA settings page
// (#/sla/settings, "Request change" for a Program Director, "Edit" for an
// Administrator; build slice 9, area A7; decisions G204, G208, G209, G212 and
// G213 in docs/research/slice9/decisions-9.md). Covered here:
//   - UI-DS-PAGE-006: the Sheet opens holding the live calendar (timezone,
//     the business window in two TimeInputs, working days, the holiday list,
//     the coverage date), a reason and the activation choice of the role
//     ("On approval" for a Program Director, "Immediately" for an
//     Administrator, "At a time" for both);
//   - SLA-UI-015: "Add US federal holidays for <year>" offers the year after
//     holidaysCoveredThroughDate, or the current year when that year is not
//     covered, and merges usFederalHolidays(year) into the proposal by date,
//     existing entries kept, the coverage date moved to December 31 of that
//     year only when contiguous (G213);
//   - SLA-GOV-053: the form checks the proposal with the shared
//     validateCalendar before it sends: a failing value shows the shared
//     message at its field and sends nothing;
//   - G204 and G208 (SLA-SCREEN specs): the create
//     body, the holiday Add and Remove, the reason minimum, the bounded "At a
//     time" input, "Preview example deadlines", a 422 at
//     proposedValue.<path> shown at the field, and BASE_REVISION_CHANGED
//     keeping the typed values and sending again on the live revision;
//   - G209: the Sheet registers with the unsaved-changes guard
//     (UI-NAV-DIRTY-003, cited without a marker change).
//
// Staged under tests/_pending/slice9/unit/governance/; the slice-9 pre-flight
// moves it to tests/unit/governance/ (and the A4 helper to
// tests/helpers/ui/governance-fixtures.js), so the relative imports below are
// written for those final places.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Program
// Business Calendar: the field table and Holidays; SLA Configuration
// Governance: the create body `{ programCode, subject, baseRevision,
// proposedValue, requestReason, activationLocal }`, a reason of at least 10
// characters, `activationLocal` "YYYY-MM-DDTHH:MM" or null and at most one
// year ahead, 409 BASE_REVISION_CHANGED with `details: { baseRevision,
// currentRevision, current }`, 422 paths under `proposedValue`; Preview:
// `{ programCode, subject, proposedValue, activationLocal }` answered by
// `{ changedFields, exampleDeadlines }`), docs/intent/workspace-ui/
// design-system/design-system-design.md (Page patterns: read-only settings
// with a Sheet; row overflow menu; Field errors through aria-invalid and
// aria-describedby), the shell design (Unsaved-Changes Guard: "Leave without
// saving?") and the decisions named above.
//
// Fixtures: the A4 helper's LIVE_CALENDAR (revision 1, America/Los_Angeles,
// 09:00 to 18:00, Monday to Friday, holidays through 2027-12-31). The clock
// is START_ISO, 2026-10-08T16:00Z (09:00 in Los Angeles).
//
// Contract choices where no design fixes the detail:
//   - the calendar's button is the first "Request change" or "Edit" of the
//     page (the G203 order); the Sheet is the one open `dialog`;
//   - the business window inputs are the Sheet's two `input[type="time"]`,
//     start first; the working days are checkboxes named by WEEKDAY_LABELS;
//     the reason is the textbox named "Rationale" (design-system copy rules); the send button reads
//     GOVERNANCE_ACTION_LABELS.submit ("Submit for approval");
//   - a holiday row is the `li` or `tr` of the Sheet that holds its date
//     (as an input value, the YYYY-MM-DD text or the formatLocalDate text);
//     its overflow trigger is its one `aria-haspopup="menu"` button, the
//     item "Remove"; the add button reads "Add" or "Add holiday" and appends
//     a row with an empty date input and an empty label input;
//   - the "At a time" input is the Sheet's `input[type="datetime-local"]`;
//   - the preview shows a `table` in the Sheet with one body row per
//     `exampleDeadlines` entry;
//   - the unsaved-changes dialog holds "Leave without saving?" and names the
//     form with "proposal" in it (G209: "{program} {subject label} proposal").
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { usFederalHolidays, validateCalendar } from '../../../src/domain/calendars.js';
import { SLA_TIMEZONES } from '../../../src/domain/schemas/sla.js';
import { formatDateTime, formatLocalDate, formatZoneName } from '../../../src/ui/format.js';
import { GOVERNANCE_ACTION_LABELS, WEEKDAY_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { reply, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { squash } from '../../helpers/ui/evaluation-projections.js';
import {
  LIVE_CALENDAR,
  PREVIEW_PATH,
  PROGRAM_CODE,
  PROGRAM_ZONE,
  REQUEST_PATH,
  REQUEST_REASON,
  calendarValue,
  closeGovernancePage,
  openGovernancePage,
  requestRecord,
} from '../../helpers/ui/governance-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const PATH = '#/sla/settings';
const CREATE = `POST ${REQUEST_PATH}`;
const SUBMIT = () => label(GOVERNANCE_ACTION_LABELS, 'submit');
const PREFILL = (year) => `Add US federal holidays for ${year}`;
const GUARD_TITLE = 'Leave without saving?';
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const STAGE_ROWS = Object.freeze([
  ['qas_submission', null],
  ['qas_rework', null],
  ['qa_lead_review', 'critical'],
  ['qa_lead_review', 'high'],
  ['qa_lead_review', 'medium'],
  ['qa_lead_review', 'meets_standard'],
  ['ops_coaching', null],
  ['qa_lead_verification', null],
]);

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1440);
  // Testing Library's async wrapper advances fake timers only through a `jest` global, so an awaited user-event
  // gesture resolves under the harness's fake clock (as the case page tests stub it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
});

afterEach(() => {
  closeGovernancePage();
  page = undefined;
});

/** A 201 create answer echoing the sent proposal as a pending request. */
function created(request) {
  const body = request.body ?? {};
  return reply(201, {
    data: requestRecord('pending_approval', { subject: 'calendar', proposedValue: body.proposedValue, requestReason: body.requestReason }),
    meta: { storeEpoch: STORE_EPOCH, storeRev: 43 },
  });
}

/** A 422 VALIDATION_FAILED answer with `fields`. */
function validationFailed(fields) {
  return reply(422, { error: { code: 'VALIDATION_FAILED', message: 'Some fields need attention.', fields, details: { requestId: 'req-validation-failed' } } });
}

/** Open #/sla/settings as `role` and the calendar's Sheet; returns the Sheet. */
async function openCalendarSheet({ role = 'program_director', responses = {}, ...options } = {}) {
  page = await openGovernancePage({ path: PATH, role, responses: { [CREATE]: created, ...responses }, ...options });
  page.user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  const name = role === 'administrator' ? /^Edit\b/ : /^Request change\b/;
  const main = document.getElementById('main-content');
  const buttons = within(main).getAllByRole('button', { name });
  await page.user.click(buttons[0]);
  await settle(30);
  const sheet = screen.getByRole('dialog');
  expect(sheet.querySelectorAll('input[type="time"]'), 'the calendar Sheet').toHaveLength(2);
  return sheet;
}

function sheet() {
  return screen.queryAllByRole('dialog').find((d) => d.querySelectorAll('input[type="time"]').length === 2) ?? null;
}

function timeInputs(root = sheet()) {
  const [start, end] = root.querySelectorAll('input[type="time"]');
  return { start, end };
}

async function setValue(input, value) {
  await act(async () => {
    fireEvent.change(input, { target: { value } });
  });
  await settle(10);
}

async function typeReason(text, root = sheet()) {
  await setValue(within(root).getByRole('textbox', { name: /^Rationale/ }), text);
}

async function send(root = sheet()) {
  await page.user.click(within(root).getByRole('button', { name: SUBMIT() }));
  await settle(40);
}

const creates = () => page.posts(REQUEST_PATH);

/** The text of `element` plus the values of its form controls, whitespace removed. */
function textAndValues(element) {
  const values = [...element.querySelectorAll('input, textarea')].map((el) => el.value).join(' ');
  return squash(`${element.textContent} ${values}`);
}

/** The holiday row of the Sheet holding `date`. */
function holidayRow(date, root = sheet()) {
  const forms = [date, formatLocalDate(date)].map(squash);
  return [...root.querySelectorAll('li, tr')].find((row) => {
    const text = textAndValues(row);
    return forms.some((form) => text.includes(form));
  }) ?? null;
}

/** The message the control `input` is described by (its Field error included). */
function describedText(input) {
  return (input.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

const sortedByDate = (list) => [...list].sort((a, b) => (a.holidayDate < b.holidayDate ? -1 : a.holidayDate > b.holidayDate ? 1 : 0));

// ---------------------------------------------------------------------------

describe('the calendar Sheet opens on the live calendar', () => {
  // @spec UI-DS-FMT-035
  it('shows the live time zone and offers every zone by its name with its ID', async () => {
    const root = await openCalendarSheet({ role: 'administrator' });
    const zone = within(root).getByRole('combobox', { name: /zone/i });
    expect(zone.textContent.trim()).toBe('Pacific Time (America/Los_Angeles)');

    await page.user.click(zone);
    await settle(10);
    const offered = screen.getAllByRole('option').map((option) => option.textContent.trim());
    expect(offered).toEqual(SLA_TIMEZONES.map(formatZoneName));
    expect(offered).toContain('Eastern Time (America/New_York)');
    expect(offered).toContain('UTC');
  });

  // @spec UI-DS-PAGE-006, SLA-SCREEN-009, SLA-SCREEN-011
  it('as a Program Director, holds the live window, working days and holidays, an empty reason, and the activation choices "On approval" (chosen) and "At a time"', async () => {
    const root = await openCalendarSheet({ role: 'program_director' });

    const { start, end } = timeInputs(root);
    expect(start.value).toBe(LIVE_CALENDAR.businessStartLocal);
    expect(end.value).toBe(LIVE_CALENDAR.businessEndLocal);
    for (const day of WEEKDAYS) {
      const box = within(root).getByRole('checkbox', { name: label(WEEKDAY_LABELS, day) });
      expect(box, day).toHaveAttribute('aria-checked', String(LIVE_CALENDAR.workingDays.includes(day)));
    }
    expect(within(root).getByRole('combobox', { name: /zone/i }), 'the timezone Select').toBeTruthy();
    for (const holiday of LIVE_CALENDAR.holidays) {
      expect(holidayRow(holiday.holidayDate, root), holiday.holidayDate).not.toBeNull();
    }
    expect(within(root).getByRole('textbox', { name: /^Rationale/ }).value).toBe('');

    const onApproval = within(root).getByRole('radio', { name: 'On approval' });
    expect(onApproval).toHaveAttribute('aria-checked', 'true');
    expect(within(root).getByRole('radio', { name: 'At a time' })).toHaveAttribute('aria-checked', 'false');
    expect(within(root).queryByRole('radio', { name: 'Immediately' })).toBeNull();
  });

  // @spec SLA-SCREEN-009
  it('holds the holiday coverage date as a date input with no upper bound', async () => {
    const root = await openCalendarSheet();

    const coverage = [...root.querySelectorAll('input[type="date"]')].filter((el) => !el.closest('li'));
    expect(coverage, 'one date input outside the holiday rows').toHaveLength(1);
    expect(coverage[0].value).toBe(LIVE_CALENDAR.holidaysCoveredThroughDate);
    expect(coverage[0], 'no upper bound, so a later year can be covered').not.toHaveAttribute('max');
  });

  // @spec UI-DS-PAGE-006, SLA-SCREEN-011
  it('as an Administrator, offers "Immediately" (chosen) and "At a time" and no "On approval"', async () => {
    const root = await openCalendarSheet({ role: 'administrator' });

    expect(within(root).getByRole('radio', { name: 'Immediately' })).toHaveAttribute('aria-checked', 'true');
    expect(within(root).getByRole('radio', { name: 'At a time' })).toBeTruthy();
    expect(within(root).queryByRole('radio', { name: 'On approval' })).toBeNull();
  });

  // @spec SLA-SCREEN-012, UI-DS-PAGE-006
  it('sends a Program Director\'s change as one create with the whole calendar value, the reason, the live revision and activation null', async () => {
    const root = await openCalendarSheet();
    await setValue(timeInputs(root).end, '17:00');
    await typeReason(REQUEST_REASON, root);
    await send(root);

    expect(creates()).toHaveLength(1);
    expect(creates()[0].body).toEqual({
      programCode: PROGRAM_CODE,
      subject: 'calendar',
      baseRevision: LIVE_CALENDAR.revision,
      proposedValue: { ...calendarValue(), businessEndLocal: '17:00' },
      requestReason: REQUEST_REASON,
      activationLocal: null,
    });
    expect(sheet(), 'the Sheet closes on the 201').toBeNull();
  });
});

describe('Add US federal holidays for <year>', () => {
  // @spec SLA-UI-015
  it('offers the year after holidaysCoveredThroughDate and merges that year\'s federal holidays into the proposal, existing entries kept and coverage moved to December 31', async () => {
    const root = await openCalendarSheet();
    expect(LIVE_CALENDAR.holidaysCoveredThroughDate).toBe('2027-12-31');

    const prefill = within(root).getByRole('button', { name: PREFILL(2028) });
    await page.user.click(prefill);
    await settle(20);

    for (const holiday of usFederalHolidays(2028)) {
      expect(holidayRow(holiday.holidayDate, root), holiday.holidayDate).not.toBeNull();
    }
    expect(textAndValues(root)).toContain(squash('Juneteenth National Independence Day'));

    await typeReason(REQUEST_REASON, root);
    await send(root);

    expect(creates()).toHaveLength(1);
    const { proposedValue } = creates()[0].body;
    expect(sortedByDate(proposedValue.holidays)).toEqual(sortedByDate([...LIVE_CALENDAR.holidays, ...usFederalHolidays(2028)]));
    expect(proposedValue.holidaysCoveredThroughDate).toBe('2028-12-31');
    expect(validateCalendar(proposedValue).ok).toBe(true);
  });

  // @spec SLA-UI-015
  it('offers the current year when it is not covered, and keeps the coverage date when the added year would leave a gap', async () => {
    const stale = { ...LIVE_CALENDAR, holidays: [], holidaysCoveredThroughDate: '2024-12-31' };
    const root = await openCalendarSheet({ calendars: [stale] });
    expect(new Date(START_ISO).getUTCFullYear()).toBe(2026);

    expect(within(root).queryByRole('button', { name: PREFILL(2025) })).toBeNull();
    await page.user.click(within(root).getByRole('button', { name: PREFILL(2026) }));
    await settle(20);
    await typeReason(REQUEST_REASON, root);
    await send(root);

    const { proposedValue } = creates()[0].body;
    expect(sortedByDate(proposedValue.holidays)).toEqual(sortedByDate(usFederalHolidays(2026)));
    expect(proposedValue.holidaysCoveredThroughDate, '2025 is not covered, so coverage stays').toBe('2024-12-31');
  });

  // @spec SLA-UI-015
  it('keeps an existing entry\'s label when the pre-fill reaches its date', async () => {
    const own = { holidayDate: usFederalHolidays(2028)[0].holidayDate, label: 'Test local name for this day' };
    const root = await openCalendarSheet({ calendars: [{ ...LIVE_CALENDAR, holidays: [...LIVE_CALENDAR.holidays, own] }] });

    await page.user.click(within(root).getByRole('button', { name: PREFILL(2028) }));
    await settle(20);
    await typeReason(REQUEST_REASON, root);
    await send(root);

    const holidays = creates()[0].body.proposedValue.holidays;
    expect(holidays.filter((h) => h.holidayDate === own.holidayDate)).toEqual([own]);
  });
});

describe('the holiday list', () => {
  // @spec SLA-SCREEN-009
  it('adds a holiday through Add and removes one through Remove in its row overflow menu', async () => {
    const root = await openCalendarSheet();

    const removed = '2026-11-26';
    const row = holidayRow(removed, root);
    expect(row, 'the Thanksgiving 2026 row').not.toBeNull();
    const trigger = row.querySelector('button[aria-haspopup="menu"]');
    expect(trigger, 'the row overflow menu').not.toBeNull();
    trigger.focus();
    await page.user.keyboard('{Enter}');
    await settle(20);
    await page.user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Remove' }));
    await settle(20);
    expect(holidayRow(removed, root), 'the row is gone').toBeNull();

    await page.user.click(within(root).getByRole('button', { name: /^Add( holiday)?$/i }));
    await settle(20);
    const emptyDate = [...root.querySelectorAll('input[type="date"]')].filter((el) => el.value === '').at(-1);
    const emptyLabel = [...root.querySelectorAll('input:not([type]), input[type="text"]')].filter((el) => el.value === '').at(-1);
    expect(emptyDate, 'the new row\'s date').toBeTruthy();
    expect(emptyLabel, 'the new row\'s label').toBeTruthy();
    await setValue(emptyDate, '2027-03-15');
    await setValue(emptyLabel, 'Test founders day');

    await typeReason(REQUEST_REASON, root);
    await send(root);

    const holidays = creates()[0].body.proposedValue.holidays;
    expect(holidays.map((h) => h.holidayDate)).not.toContain(removed);
    expect(holidays).toContainEqual({ holidayDate: '2027-03-15', label: 'Test founders day' });
    expect(holidays).toHaveLength(LIVE_CALENDAR.holidays.length);
  });
});

describe('validation before the send', () => {
  // @spec SLA-GOV-053
  it('shows validateCalendar\'s message at the end time when the end is not after the start, and sends nothing', async () => {
    const root = await openCalendarSheet();
    const expected = validateCalendar({ ...calendarValue(), businessEndLocal: '08:00' }).fields.businessEndLocal;
    expect(expected).toBeTruthy();

    await setValue(timeInputs(root).end, '08:00');
    await typeReason(REQUEST_REASON, root);
    await send(root);

    expect(creates()).toHaveLength(0);
    const { end } = timeInputs(root);
    expect(end).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(end)).toContain(expected);
  });

  // @spec SLA-GOV-053
  it('shows validateCalendar\'s message when no working day is chosen, and sends nothing', async () => {
    const root = await openCalendarSheet();
    const expected = validateCalendar({ ...calendarValue(), workingDays: [] }).fields.workingDays;

    for (const day of LIVE_CALENDAR.workingDays) {
      await page.user.click(within(root).getByRole('checkbox', { name: label(WEEKDAY_LABELS, day) }));
    }
    await settle(10);
    await typeReason(REQUEST_REASON, root);
    await send(root);

    expect(creates()).toHaveLength(0);
    expect(squash(root.textContent)).toContain(squash(expected));
  });

  // @spec SLA-GOV-053
  it('shows validateCalendar\'s message at a holiday that repeats a listed date, and sends nothing', async () => {
    const root = await openCalendarSheet();
    const duplicate = LIVE_CALENDAR.holidays[0].holidayDate;
    const expected = validateCalendar({
      ...calendarValue(),
      holidays: [...calendarValue().holidays, { holidayDate: duplicate, label: 'Test second entry' }],
    }).fields[`holidays.${LIVE_CALENDAR.holidays.length}.holidayDate`];
    expect(expected).toBeTruthy();

    await page.user.click(within(root).getByRole('button', { name: /^Add( holiday)?$/i }));
    await settle(20);
    const emptyDate = [...root.querySelectorAll('input[type="date"]')].filter((el) => el.value === '').at(-1);
    const emptyLabel = [...root.querySelectorAll('input:not([type]), input[type="text"]')].filter((el) => el.value === '').at(-1);
    await setValue(emptyDate, duplicate);
    await setValue(emptyLabel, 'Test second entry');
    await typeReason(REQUEST_REASON, root);
    await send(root);

    expect(creates()).toHaveLength(0);
    expect(emptyDate).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(emptyDate)).toContain(expected);
  });

  // @spec SLA-SCREEN-010, UI-DS-LABEL-066
  it('refuses a reason under 10 characters at the reason field and sends nothing', async () => {
    const root = await openCalendarSheet();
    await setValue(timeInputs(root).end, '17:00');
    await typeReason('Too short', root);
    await send(root);

    expect(creates()).toHaveLength(0);
    expect(within(root).getByRole('textbox', { name: /^Rationale/ })).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('activation, preview and the server\'s answers', () => {
  // @spec SLA-SCREEN-011, UI-DS-FORM-050
  it('"At a time" shows a date and time input bounded from now to one year ahead in the program zone and sends its wall-clock value', async () => {
    const root = await openCalendarSheet();
    expect(root.querySelector('input[type="datetime-local"]'), 'hidden while "On approval" is chosen').toBeNull();

    await page.user.click(within(root).getByRole('radio', { name: 'At a time' }));
    await settle(20);
    const when = root.querySelector('input[type="datetime-local"]');
    expect(when).not.toBeNull();
    // START_ISO is 09:00 on Oct 8, 2026 in America/Los_Angeles.
    expect(when.getAttribute('min') ?? '').toMatch(/^2026-10-08T09:00/);
    expect(when.getAttribute('max') ?? '').toMatch(/^2027-10-08T09:00/);

    await setValue(when, '2026-10-20T09:00');
    await setValue(timeInputs(root).end, '17:00');
    await typeReason(REQUEST_REASON, root);
    await send(root);

    expect(creates()[0].body.activationLocal).toBe('2026-10-20T09:00');
  });

  // @spec SLA-SCREEN-013
  it('"Preview example deadlines" sends the preview query on demand and shows one row per example deadline', async () => {
    const exampleDeadlines = STAGE_ROWS.map(([stageType, severity], i) => ({
      stageType,
      severity,
      startedAtIso: START_ISO,
      currentDeadlineIso: new Date(Date.parse(START_ISO) + (i + 1) * 3_600_000).toISOString(),
      proposedDeadlineIso: new Date(Date.parse(START_ISO) + (i + 2) * 3_600_000).toISOString(),
    }));
    const root = await openCalendarSheet({
      responses: {
        [`POST ${PREVIEW_PATH}`]: reply(200, {
          data: { changedFields: [{ field: 'businessEndLocal', from: '18:00', to: '17:00' }], exampleDeadlines },
          meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
        }),
      },
    });
    await setValue(timeInputs(root).end, '17:00');
    expect(page.posts(PREVIEW_PATH), 'no preview before it is asked for').toHaveLength(0);

    await page.user.click(within(root).getByRole('button', { name: 'Preview example deadlines' }));
    await settle(40);

    expect(page.posts(PREVIEW_PATH)).toHaveLength(1);
    expect(page.posts(PREVIEW_PATH)[0].body).toEqual({
      programCode: PROGRAM_CODE,
      subject: 'calendar',
      proposedValue: { ...calendarValue(), businessEndLocal: '17:00' },
      activationLocal: null,
    });
    const table = root.querySelector('table');
    expect(table, 'the example deadlines table').not.toBeNull();
    const bodyRows = within(table).getAllByRole('row').filter((row) => within(row).queryAllByRole('cell').length > 0);
    expect(bodyRows).toHaveLength(exampleDeadlines.length);
    expect(creates(), 'the preview creates nothing').toHaveLength(0);
  });

  // @spec UI-DS-PAGE-022
  it('writes the example deadlines in the compact date-time form inside the Sheet', async () => {
    const exampleDeadlines = STAGE_ROWS.map(([stageType, severity], i) => ({
      stageType,
      severity,
      startedAtIso: START_ISO,
      currentDeadlineIso: new Date(Date.parse(START_ISO) + (i + 1) * 3_600_000).toISOString(),
      proposedDeadlineIso: new Date(Date.parse(START_ISO) + (i + 2) * 3_600_000).toISOString(),
    }));
    const root = await openCalendarSheet({
      responses: {
        [`POST ${PREVIEW_PATH}`]: reply(200, {
          data: { changedFields: [{ field: 'businessEndLocal', from: '18:00', to: '17:00' }], exampleDeadlines },
          meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
        }),
      },
    });
    await setValue(timeInputs(root).end, '17:00');
    await page.user.click(within(root).getByRole('button', { name: 'Preview example deadlines' }));
    await settle(40);
    const rows = within(root.querySelector('table')).getAllByRole('row').filter((row) => within(row).queryAllByRole('cell').length > 0);
    expect(rows).toHaveLength(exampleDeadlines.length);
    rows.forEach((row, i) => {
      const [, current, proposed] = within(row).getAllByRole('cell').map((cell) => squash(cell.textContent));
      const compact = (iso) => squash(formatDateTime(iso, { timeZone: PROGRAM_ZONE, variant: 'compact', now: START_ISO }));
      expect(current).toBe(compact(exampleDeadlines[i].currentDeadlineIso));
      expect(proposed).toBe(compact(exampleDeadlines[i].proposedDeadlineIso));
      expect(current, 'no year in the same calendar year').not.toContain('2026');
    });
  });

  // @spec SLA-SCREEN-014
  it('shows a 422 at proposedValue.businessEndLocal at the end time and keeps the Sheet open', async () => {
    const message = 'Test server message for the business end.';
    const root = await openCalendarSheet({ responses: { [CREATE]: validationFailed({ 'proposedValue.businessEndLocal': message }) } });
    await setValue(timeInputs(root).end, '17:00');
    await typeReason(REQUEST_REASON, root);
    await send(root);

    expect(creates()).toHaveLength(1);
    expect(sheet(), 'the Sheet stays open').not.toBeNull();
    const { end } = timeInputs();
    expect(end.value).toBe('17:00');
    expect(end).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(end)).toContain(message);
  });

  // @spec SLA-SCREEN-015
  it('on 409 BASE_REVISION_CHANGED keeps the typed values, says the calendar changed, and sends again on the live revision', async () => {
    const live = { ...LIVE_CALENDAR, revision: 2, version: 2, businessStartLocal: '08:00' };
    const conflict = () => {
      page.server.calendars.set(live.id, live);
      return reply(409, {
        error: {
          code: 'BASE_REVISION_CHANGED',
          message: 'The calendar changed since this proposal was built.',
          fields: {},
          details: { requestId: 'req-base-revision', baseRevision: 1, currentRevision: 2, current: calendarValue(live) },
        },
      });
    };
    const root = await openCalendarSheet({ responses: { [CREATE]: [conflict, created] } });
    await setValue(timeInputs(root).end, '17:00');
    await typeReason(REQUEST_REASON, root);
    await send(root);

    expect(creates()).toHaveLength(1);
    const kept = sheet();
    expect(kept, 'the Sheet stays open').not.toBeNull();
    expect(timeInputs(kept).end.value, 'the typed end is kept').toBe('17:00');
    expect(within(kept).getByRole('textbox', { name: /^Rationale/ }).value).toBe(REQUEST_REASON);
    expect(kept.querySelector('[role="alert"], [role="status"]'), 'the Sheet says the live value changed').not.toBeNull();

    await send(kept);

    expect(creates()).toHaveLength(2);
    expect(creates()[1].body.baseRevision).toBe(2);
    expect(creates()[1].body.proposedValue.businessEndLocal).toBe('17:00');
  });
});

describe('the Sheet in the unsaved-changes guard', () => {
  /** The unsaved-changes dialog, or null. */
  function guardDialog() {
    return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes(GUARD_TITLE)) ?? null;
  }

  // @spec SLA-SCREEN-017, UI-NAV-DIRTY-003
  it('a typed reason holds an in-app move with the guard naming the proposal, and Stay keeps the Sheet and the text', async () => {
    const root = await openCalendarSheet();
    await typeReason(REQUEST_REASON, root);

    await page.navigateTo('#/work');
    const guard = guardDialog();
    expect(guard, 'the unsaved-changes dialog').not.toBeNull();
    expect(guard.textContent).toMatch(/proposal/i);

    await page.user.click(within(guard).getByRole('button', { name: 'Stay' }));
    await settle(40);
    expect(window.location.hash).toBe(PATH);
    expect(within(sheet()).getByRole('textbox', { name: /^Rationale/ }).value).toBe(REQUEST_REASON);
    expect(creates()).toHaveLength(0);
  });

  // @spec SLA-SCREEN-017
  it('an untouched Sheet lets an in-app move go without the guard', async () => {
    await openCalendarSheet();

    await page.navigateTo('#/work');
    expect(guardDialog()).toBeNull();
    expect(window.location.hash).toBe('#/work');
  });
});

// Slice 9 closure (walkthrough W3, W4, W9; critique C1): the holiday order, the
// send confirmation and the guard label (SLA design, Governance Screens:
// Proposal Sheets and Unsaved changes).
describe('holiday order, confirmation and guard label', () => {
  /** The unsaved-changes dialog, or null. */
  function guardDialog() {
    return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes(GUARD_TITLE)) ?? null;
  }

  /** Adds one holiday row through "Add holiday" and fills it. */
  async function addHoliday(root, date, text) {
    await page.user.click(within(root).getByRole('button', { name: /^Add( holiday)?$/i }));
    await settle(20);
    const emptyDate = [...root.querySelectorAll('input[type="date"]')].filter((el) => el.value === '').at(-1);
    const emptyLabel = [...root.querySelectorAll('input:not([type]), input[type="text"]')].filter((el) => el.value === '').at(-1);
    await setValue(emptyDate, date);
    await setValue(emptyLabel, text);
    return { dateInput: emptyDate, labelInput: emptyLabel };
  }

  // @spec SLA-SCREEN-037
  it('sends the holidays in date order, a holiday added last sent at its date', async () => {
    const root = await openCalendarSheet();
    await addHoliday(root, '2025-12-30', 'Test year-end closure');
    await typeReason(REQUEST_REASON, root);
    await send(root);

    expect(creates()).toHaveLength(1);
    const dates = creates()[0].body.proposedValue.holidays.map((h) => h.holidayDate);
    expect(dates[0]).toBe('2025-12-30');
    expect(dates).toEqual([...dates].sort());
    expect(dates).toHaveLength(LIVE_CALENDAR.holidays.length + 1);
  });

  // @spec SLA-SCREEN-037
  it('lists the holidays in date order when it opens on a live list stored out of order', async () => {
    const reversed = { ...LIVE_CALENDAR, holidays: [...LIVE_CALENDAR.holidays].reverse() };
    const root = await openCalendarSheet({ calendars: [reversed] });
    const shown = [...root.querySelectorAll('li input[type="date"]')].map((el) => el.value);
    expect(shown).toHaveLength(LIVE_CALENDAR.holidays.length);
    expect(shown).toEqual([...shown].sort());
  });

  // @spec SLA-SCREEN-037, SLA-SCREEN-014
  it('shows a 422 at proposedValue.holidays.0.label on the row sent first, the holiday added last', async () => {
    const message = 'Test message for the first holiday sent.';
    const root = await openCalendarSheet({ responses: { [CREATE]: validationFailed({ 'proposedValue.holidays.0.label': message }) } });
    const { labelInput } = await addHoliday(root, '2025-12-30', 'Test year-end closure');
    await typeReason(REQUEST_REASON, root);
    await send(root);

    expect(creates()).toHaveLength(1);
    expect(labelInput).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(labelInput)).toContain(message);
    const firstLive = holidayRow(LIVE_CALENDAR.holidays[0].holidayDate, root);
    expect(squash(firstLive.textContent)).not.toContain(squash(message));
  });

  // @spec SLA-SCREEN-047
  it('closes the Sheet after a send with the success toast "{record title}: submitted for approval"', async () => {
    const root = await openCalendarSheet();
    await setValue(timeInputs(root).end, '17:00');
    await typeReason(REQUEST_REASON, root);
    await send(root);
    await settle(40);

    expect(sheet(), 'the Sheet closes').toBeNull();
    expect(squash(document.body.textContent)).toMatch(/Businesscalendarchange:submittedforapproval/);
  });

  // @spec SLA-SCREEN-017
  it('names the proposal "{program} business calendar proposal" in the unsaved-changes guard', async () => {
    const root = await openCalendarSheet();
    await typeReason(REQUEST_REASON, root);

    await page.navigateTo('#/work');
    const guard = guardDialog();
    expect(guard, 'the unsaved-changes dialog').not.toBeNull();
    expect(squash(guard.textContent)).toContain(squash(`${PROGRAM_CODE} business calendar proposal`));
    expect(within(guard).queryByRole('button', { name: 'Save and leave' }), 'a proposal registers no save').toBeNull();
  });
});
