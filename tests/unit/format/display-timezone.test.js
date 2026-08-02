// The display timezone rule for slice-3 screens (sub-slice 3b, area B5): which
// zone each displayed instant is shown in, the organization timezone for
// instants that belong to no program, no fallback beyond the four steps, day
// grouping by the same rule, and the formatEncounter missing-zone path that
// must still name a zone for any time of day it shows.
//
// Staged under tests/_pending/unit/format/; the 3b pre-flight moves it to
// tests/unit/format/. Imports use the `@` alias (src/), so the move changes
// nothing.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/design-system/design-system-design.md,
//     Formatting and Labels, "Display timezone rule" (the four steps, no
//     further fallback, the "(timezone missing)" marker, grouping by day per
//     item);
//   - UI-DS-TZ-001 to 006, 009, 010 and MDATA-ORG-014;
//   - docs/research/shots/slice1/coherence.md (the UI-DS-TZ-001 gap:
//     formatEncounter({ encounterLocal: '2026-10-02T14:10' }) shows a time of
//     day with no zone);
//   - the bootstrap body (server/routes/bootstrap.js): `programCalendars[]`
//     with `programCode` and `timezone`, and `settings.organization.timezone`;
//   - decision G19 (day keys through DATA's localDateOf(iso, timezone)).
//
// Module contract under test (no design names the rule's function; this is
// the contract choice, to be recorded in the design-system Module Map):
//   displayTimeZone(source, bootstrap) in src/ui/format.js returns the IANA
//   zone the rule selects, or null when that zone is absent:
//     source.attempt       -> attempt.calendarSnapshot.timezone (step 1)
//     source.evaluation    -> evaluation.content.timezone        (step 2)
//     source.notification  -> params.timezone, else the organization zone
//     source.programCode   -> that program's calendar timezone   (step 3)
//     none of the above    -> settings.organization.timezone     (step 4)
//   checked in that order; `bootstrap` is the bootstrap `data`.
//
// Partial in slice 3 (plan notes): TZ-004 covers recurrence cases here
// (governance items arrive in slice 9); TZ-005 covers notifications and
// records with no program (system health and audit history in
// tests/unit/admin/SystemHealthPage.test.jsx and AuditHistoryPage.test.jsx,
// save status slice 4);
// TZ-006 covers the slice-3 sources.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { displayTimeZone, formatDateTime, formatEncounter } from '@/ui/format.js';
import { localDateOf } from '@/domain/dates.js';
import { norm } from '../helpers/formatting.js';

const ORIGINAL_TZ = process.env.TZ;
// A machine zone no source below uses, so a browser-zone fallback shows.
const MACHINE_ZONE = 'Pacific/Kiritimati';

const ORG_ZONE = 'Asia/Karachi';
const BOOT = Object.freeze({
  settings: { organization: { name: 'Test Org', endorsementLine: 'Test line', supportContact: '', timezone: ORG_ZONE } },
  programCalendars: [
    { id: 'CAL-01TESTCAL0000000000000001', programCode: 'PRG-WEST', timezone: 'America/Los_Angeles' },
    { id: 'CAL-01TESTCAL0000000000000002', programCode: 'PRG-MID', timezone: 'America/Chicago' },
  ],
});

const attemptIn = (timezone) => ({
  id: 'ATT-01TESTATT0000000000000001',
  stageType: 'qa_lead_review',
  startedAtIso: '2026-10-05T14:00:00.000Z',
  deadlineIso: '2026-10-05T20:00:00.000Z',
  calendarSnapshot: timezone === undefined ? {} : { timezone },
});
const evaluationIn = (timezone, programCode = 'PRG-WEST') => ({
  id: 'EV-9101',
  programCode,
  content: timezone === undefined ? { encounterLocal: '2026-10-02T14:10' } : { encounterLocal: '2026-10-02T14:10', timezone },
});
const notificationWith = (params) => ({ id: 'NTF-01TESTNTF0000000000000001', type: 'sla_due_soon', params });

const isAbsent = (zone) => zone === null || zone === undefined;

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  process.env.TZ = MACHINE_ZONE;
});
afterEach(() => {
  errorSpy.mockRestore();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe('UI-DS-TZ-001: every displayed time of day names its zone', () => {
  // Every "h:mm AM|PM" in the text is followed by a zone name (an
  // abbreviation such as CDT or UTC, or a GMT offset), never by the marker.
  function timesWithoutZone(text) {
    return [...norm(text).matchAll(/\d{1,2}:\d{2} [AP]M(?! (?:[A-Z]{2,5}\b|GMT[+-]\d))/g)].map((m) => m[0]);
  }

  // @spec UI-DS-TZ-001
  it('formatEncounter names a zone for the time of day it shows when content.timezone and encounterAtIso are absent', () => {
    const text = formatEncounter({ encounterLocal: '2026-10-02T14:10' }, { recordKey: 'evaluation:EV-9111' });
    expect(text).not.toBe('');
    expect(timesWithoutZone(text)).toEqual([]);
    expect(norm(text).endsWith('(timezone missing)')).toBe(true);
  });

  // @spec UI-DS-TZ-001
  it('formatEncounter names a zone when content.timezone is absent and encounterAtIso is present', () => {
    const text = formatEncounter(
      { encounterLocal: '2026-10-02T14:10', encounterAtIso: '2026-10-02T19:10:00.000Z' },
      { recordKey: 'evaluation:EV-9112' },
    );
    expect(timesWithoutZone(text)).toEqual([]);
    expect(norm(text).endsWith('(timezone missing)')).toBe(true);
  });

  // @spec UI-DS-TZ-001
  it('formatEncounter names the zone with its timezone present', () => {
    const text = formatEncounter({
      encounterLocal: '2026-10-02T14:10',
      encounterAtIso: '2026-10-02T19:10:00.000Z',
      timezone: 'America/Chicago',
    });
    expect(norm(text)).toBe('Oct 2, 2026, 2:10 PM CDT');
  });
});

describe('the four-step display timezone rule', () => {
  // @spec UI-DS-TZ-002
  it('shows times inside an SLA attempt in the attempt calendarSnapshot.timezone, over the evaluation zone', () => {
    const attempt = attemptIn('America/Chicago');
    const evaluation = evaluationIn('America/Denver');
    const zone = displayTimeZone({ attempt, evaluation }, BOOT);
    expect(zone).toBe('America/Chicago');
    expect(norm(formatDateTime(attempt.deadlineIso, { timeZone: zone, variant: 'time' }))).toBe('3:00 PM CDT');
  });

  // @spec UI-DS-TZ-003
  it("shows other evaluation times in the evaluation's content.timezone, over its program calendar", () => {
    const evaluation = evaluationIn('America/Denver', 'PRG-WEST');
    const zone = displayTimeZone({ evaluation }, BOOT);
    expect(zone).toBe('America/Denver');
    expect(norm(formatDateTime('2026-10-05T16:29:00.000Z', { timeZone: zone, variant: 'datetime' }))).toBe(
      'Oct 5, 2026, 10:29 AM MDT',
    );
  });

  // @spec UI-DS-TZ-004
  it("shows a recurrence case's times in its program's calendar timezone from bootstrap", () => {
    expect(displayTimeZone({ programCode: 'PRG-WEST' }, BOOT)).toBe('America/Los_Angeles');
    expect(displayTimeZone({ programCode: 'PRG-MID' }, BOOT)).toBe('America/Chicago');
  });

  // @spec UI-DS-TZ-004
  it('reads the program zone from the bootstrap it is given, so a calendar change shows at the next bootstrap', () => {
    const changed = { ...BOOT, programCalendars: [{ programCode: 'PRG-WEST', timezone: 'America/Denver' }] };
    expect(displayTimeZone({ programCode: 'PRG-WEST' }, changed)).toBe('America/Denver');
  });

  // @spec UI-DS-TZ-005, MDATA-ORG-014
  it('shows a notification without params.timezone in settings.organization.timezone', () => {
    const zone = displayTimeZone({ notification: notificationWith({ evaluationId: 'EV-9101' }) }, BOOT);
    expect(zone).toBe(ORG_ZONE);
    expect(norm(formatDateTime('2026-10-05T16:29:00.000Z', { timeZone: zone, variant: 'time' }))).toBe('9:29 PM GMT+5');
  });

  // @spec UI-DS-TZ-005, MDATA-ORG-014
  it('shows an instant that belongs to no program in settings.organization.timezone', () => {
    expect(displayTimeZone({}, BOOT)).toBe(ORG_ZONE);
    expect(displayTimeZone({ programCode: null }, BOOT)).toBe(ORG_ZONE);
  });

  // @spec MDATA-ORG-014
  it('follows the organization timezone setting, with no zone fixed in code', () => {
    for (const timezone of ['America/Denver', 'UTC', 'America/New_York']) {
      const boot = { ...BOOT, settings: { organization: { ...BOOT.settings.organization, timezone } } };
      expect(displayTimeZone({}, boot)).toBe(timezone);
    }
  });

  // @spec UI-DS-TZ-010
  it('shows a notification carrying params.timezone in that zone, not the organization zone', () => {
    const notification = notificationWith({ dueAtIso: '2026-10-05T19:00:00.000Z', timezone: 'America/Chicago' });
    const zone = displayTimeZone({ notification }, BOOT);
    expect(zone).toBe('America/Chicago');
    expect(norm(formatDateTime(notification.params.dueAtIso, { timeZone: zone, variant: 'time' }))).toBe('2:00 PM CDT');
  });
});

describe('UI-DS-TZ-006: no fallback beyond the four steps, never the browser zone', () => {
  const KNOWN_ZONES = [ORG_ZONE, 'America/Los_Angeles', 'America/Chicago', 'America/Denver', MACHINE_ZONE];

  // @spec UI-DS-TZ-006
  it('gives no zone for an SLA attempt without calendarSnapshot.timezone: not the evaluation, program, organization or browser zone', () => {
    const zone = displayTimeZone({ attempt: attemptIn(undefined), evaluation: evaluationIn('America/Denver') }, BOOT);
    expect(isAbsent(zone)).toBe(true);
    expect(KNOWN_ZONES).not.toContain(zone);
  });

  // @spec UI-DS-TZ-006
  it('gives no zone for an evaluation without content.timezone: not its program calendar or the organization zone', () => {
    const zone = displayTimeZone({ evaluation: evaluationIn(undefined, 'PRG-WEST') }, BOOT);
    expect(isAbsent(zone)).toBe(true);
  });

  // @spec UI-DS-TZ-006
  it('uses the organization zone only for instants with no program: a program missing from bootstrap gives no zone', () => {
    const zone = displayTimeZone({ programCode: 'PRG-GONE' }, BOOT);
    expect(isAbsent(zone)).toBe(true);
  });

  // @spec UI-DS-TZ-006
  it('never uses the browser zone, even with no organization zone in bootstrap', () => {
    const boot = { ...BOOT, settings: { organization: { ...BOOT.settings.organization, timezone: undefined } } };
    const zone = displayTimeZone({}, boot);
    expect(isAbsent(zone)).toBe(true);
    expect(zone).not.toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  // @spec UI-DS-TZ-006
  it('renders an absent zone through the missing-timezone path (UTC and the marker), never in an assumed zone', () => {
    const zone = displayTimeZone({ attempt: attemptIn(undefined) }, BOOT);
    const text = norm(
      formatDateTime('2026-10-05T20:00:00.000Z', { timeZone: zone, variant: 'datetime', recordKey: 'evaluation:EV-9121' }),
    );
    expect(text).toBe('Oct 5, 2026, 8:00 PM UTC (timezone missing)');
  });
});

describe('UI-DS-TZ-009: day grouping uses the rule per item', () => {
  // 03:30 UTC on Oct 6 is Oct 5 in Chicago and Oct 6 in Karachi and Kiritimati.
  const INSTANT = '2026-10-06T03:30:00.000Z';

  // @spec UI-DS-TZ-009
  it("chooses each item's day in that item's display zone, not one zone for the whole list", () => {
    const items = [
      { id: 'sla', source: { attempt: attemptIn('America/Chicago') } },
      { id: 'notif-no-zone', source: { notification: notificationWith({}) } },
      { id: 'notif-zoned', source: { notification: notificationWith({ timezone: 'America/Chicago' }) } },
    ];
    const days = Object.fromEntries(items.map((item) => [item.id, localDateOf(INSTANT, displayTimeZone(item.source, BOOT))]));
    expect(days).toEqual({ sla: '2026-10-05', 'notif-no-zone': '2026-10-06', 'notif-zoned': '2026-10-05' });
  });
});
