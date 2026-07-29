// SLA's part of MDATA's create-program transaction (SLA design: Interfaces >
// Server functions, `initializeProgramSla`; Program Business Calendar;
// Allowances and Alert Thresholds; Breach Category Governance).
//
// `initializeProgramSla(tx, { programCode, timezone, actorUserId, now })`
// writes, inside the caller's transaction:
//   - the program's `programCalendars` record at revision 1: the given
//     timezone (America/New_York when none is given), 09:00 to 18:00, mon to
//     fri, the US federal holidays of the current and next year from
//     `usFederalHolidays` (the current year read from `now` in that timezone)
//     and `holidaysCoveredThroughDate` December 31 of the next year;
//   - the program's `programSlaConfigs` record at revision 1 with the default
//     allowances and alert policy and `breachCategoriesRevision` 1;
//   - the four default breach categories;
//   - the `program_calendar.revised` and `program_sla_config.revised` audit
//     events.
// The records and events are stamped with the transaction's actor (the
// `actorUserId` the caller names) and commit time. It catches nothing: any
// failure, including the natural-key check on `programCode` at commit,
// fails the whole transaction.
// @spec SLA-INIT-001, SLA-INIT-002, SLA-INIT-003, SLA-INIT-004, SLA-INIT-005, SLA-INIT-006, SLA-CAL-001, SLA-CAL-010, SLA-CAL-011, SLA-CAL-013, SLA-ALLOW-001, SLA-ALLOW-003

import { usFederalHolidays } from '../../../src/domain/calendars.js';
import { localDateOf } from '../../../src/domain/dates.js';
import { DEFAULT_BREACH_CATEGORIES, defaultSlaConfig } from '../../../src/domain/sla.js';

/** The timezone of a new program calendar when none is given (SLA-CAL-010). */
const DEFAULT_TIMEZONE = 'America/New_York';

/** The default business window and working days of a new program calendar (SLA-CAL-010). */
const DEFAULT_WINDOW = Object.freeze({
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']),
});

/**
 * The year of `now` read in `timezone` (SLA design, Holidays: "the current
 * year" of a new calendar).
 * @param {string} now ISO instant
 * @param {string} timezone IANA zone
 * @returns {number}
 */
function currentYearIn(now, timezone) {
  const localDate = localDateOf(now, timezone);
  if (typeof localDate !== 'string') {
    throw new TypeError(`initializeProgramSla cannot read the local date of ${JSON.stringify(now)} in ${JSON.stringify(timezone)}.`);
  }
  return Number(localDate.slice(0, 4));
}

/** The holiday values `{ holidayDate, label }` of the current and next year. */
function federalHolidaysFor(year) {
  return [...usFederalHolidays(year), ...usFederalHolidays(year + 1)].map(({ holidayDate, label }) => ({ holidayDate, label }));
}

/**
 * Creates the program's calendar, SLA configuration and default breach
 * categories inside the caller's transaction.
 * @spec SLA-INIT-001, SLA-INIT-002, SLA-INIT-003, SLA-INIT-004, SLA-INIT-005, SLA-INIT-006
 * @param {object} tx the caller's transaction
 * @param {{ programCode: string, timezone?: string | null, actorUserId: string | null, now: string }} input
 * @returns {Promise<{ calendarId: string, slaConfigId: string, breachCategoryIds: string[] }>}
 */
export async function initializeProgramSla(tx, { programCode, timezone, now }) {
  // `actorUserId` names the transaction's actor, which stamps the records and audit events.
  const zone = timezone ?? DEFAULT_TIMEZONE;
  const year = currentYearIn(now, zone);

  const calendarId = await tx.allocateId('CAL');
  await tx.insert('programCalendars', {
    id: calendarId,
    programCode,
    revision: 1,
    timezone: zone,
    businessStartLocal: DEFAULT_WINDOW.businessStartLocal,
    businessEndLocal: DEFAULT_WINDOW.businessEndLocal,
    workingDays: [...DEFAULT_WINDOW.workingDays],
    holidays: federalHolidaysFor(year),
    holidaysCoveredThroughDate: `${String(year + 1).padStart(4, '0')}-12-31`,
    effectiveFromIso: now,
    activatedByRequestId: null,
  });

  const slaConfigId = await tx.allocateId('SLC');
  const { allowancesBusinessHours, alertPolicy } = defaultSlaConfig();
  await tx.insert('programSlaConfigs', {
    id: slaConfigId,
    programCode,
    revision: 1,
    allowancesBusinessHours,
    alertPolicy,
    breachCategoriesRevision: 1,
    effectiveFromIso: now,
    activatedByRequestId: null,
  });

  const breachCategoryIds = [];
  for (const category of DEFAULT_BREACH_CATEGORIES) {
    const id = await tx.allocateId('BRC');
    await tx.insert('breachCategories', {
      id,
      programCode,
      label: category.label,
      active: category.active,
      order: category.order,
      kind: category.kind,
    });
    breachCategoryIds.push(id);
  }

  await tx.appendAudit({
    action: 'program_calendar.revised',
    entityType: 'program_calendar',
    entityId: calendarId,
    programCode,
    details: { revision: 1 },
  });
  await tx.appendAudit({
    action: 'program_sla_config.revised',
    entityType: 'program_sla_config',
    entityId: slaConfigId,
    programCode,
    details: { revision: 1, breachCategoriesRevision: 1 },
  });

  return { calendarId, slaConfigId, breachCategoryIds };
}
