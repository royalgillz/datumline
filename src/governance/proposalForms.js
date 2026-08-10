// The pure helpers of the SLA proposal Sheets (SLA design, Governance Screens:
// Proposal Sheets and Federal holiday pre-fill): the client check before a
// create, run with the server's own validators, and the US federal holiday
// pre-fill of a calendar proposal.
import { usFederalHolidays, validateCalendar } from '../domain/calendars.js';
import { localDateOf } from '../domain/dates.js';
import { validateSlaConfig } from '../domain/sla.js';

/**
 * Validates a proposed value of `subject` ('calendar' or 'sla_config') with the
 * shared validator the server runs, every failing path under `proposedValue.`
 * as a `422` reports it (the value-level path "" as `proposedValue`).
 * @returns {{ ok: boolean, value: object | undefined, fields: Record<string, string> }}
 */
// @spec SLA-GOV-053
export function validateProposal(subject, value) {
  const result = subject === 'calendar' ? validateCalendar(value) : validateSlaConfig(value);
  const fields = Object.fromEntries(
    Object.entries(result.fields).map(([path, message]) => [path ? `proposedValue.${path}` : 'proposedValue', message]),
  );
  return { ...result, fields };
}

/**
 * The "Add US federal holidays for {year}" pre-fill: the year's federal
 * holidays merged into `calendar.holidays` by date (existing entries and labels
 * kept), and `holidaysCoveredThroughDate` moved to December 31 of `year` only
 * when coverage already reaches the end of the year before. Never changes its
 * input.
 * @returns {{ holidays: { holidayDate: string, label: string }[], holidaysCoveredThroughDate: string }}
 */
// @spec SLA-UI-015
export function federalHolidayPrefill(calendar, year) {
  const existing = calendar.holidays ?? [];
  const listed = new Set(existing.map((holiday) => holiday.holidayDate));
  const added = usFederalHolidays(year).filter((holiday) => !listed.has(holiday.holidayDate));
  const holidays = [...existing.map((holiday) => ({ ...holiday })), ...added].sort((a, b) =>
    a.holidayDate < b.holidayDate ? -1 : a.holidayDate > b.holidayDate ? 1 : 0,
  );
  const covered = calendar.holidaysCoveredThroughDate;
  const contiguous = typeof covered === 'string' && covered >= `${year - 1}-12-31`;
  return { holidays, holidaysCoveredThroughDate: contiguous ? `${year}-12-31` : covered };
}

/**
 * The year the pre-fill offers: the year after the coverage year, or the
 * current year in `timeZone` when coverage ends before it.
 * @param {{ holidaysCoveredThroughDate: string }} calendar
 * @param {string | number} now an ISO instant or epoch milliseconds
 */
// @spec SLA-UI-015
export function prefillYear(calendar, now, timeZone) {
  const iso = new Date(typeof now === 'number' ? now : Date.parse(now)).toISOString();
  const currentYear = Number((localDateOf(iso, timeZone) ?? iso).slice(0, 4));
  const coveredYear = Number(String(calendar.holidaysCoveredThroughDate ?? '').slice(0, 4));
  return Number.isInteger(coveredYear) && coveredYear > 0 ? Math.max(coveredYear + 1, currentYear) : currentYear;
}
