// The display timezone rule for governance items (sub-slice 9, area A2):
// which zone each instant of an SLA configuration request, a breach category
// change set and a configuration history entry is shown in.
//
// Staged under tests/_pending/slice9/unit/format/; the slice-9 pre-flight
// moves it to tests/unit/format/. Imports use the `@` alias (src/) and the
// tests/unit/helpers folder, so the move changes nothing.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/design-system/design-system-design.md,
//     Formatting and Labels, "Display timezone rule" step 3 (program-scoped
//     records, governance item), as decision G205 rewords it;
//   - UI-DS-TZ-004 (governance half; the recurrence half is slice 8's) and
//     UI-DS-TZ-006 (no fallback beyond the rule);
//   - decision G205 in docs/research/slice9/decisions-9.md: `activationAtIso`
//     shows in the item's stored `timezone` (the zone its `activationLocal`
//     was entered in, as an attempt uses `calendarSnapshot.timezone`); every
//     other instant of the item (requestedAtIso, decision.atIso,
//     activatedAtIso, effectiveFromIso, createdAtIso, updatedAtIso) and every
//     history entry use the program's current calendar zone from bootstrap;
//     an item with a null `timezone` (activation "On approval") uses the
//     program zone;
//   - the stored shapes in src/domain/schemas/sla.js (activationShape:
//     activationLocal, timezone, activationAtIso, decision, activatedAtIso,
//     effectiveFromIso; slaConfigurationHistory: activatedAtIso,
//     effectiveFromIso, no timezone).
//
// Module contract under test (G205; plan notes for area A2):
//   displayTimeZone(source, bootstrap) in src/ui/format.js gains the source
//   { governanceItem, field }, where `field` names the instant's path on the
//   item ('activationAtIso', 'requestedAtIso', 'decision.atIso', ...). It
//   returns the IANA zone, or null when the selected zone is absent.
//
// The bootstrap's HAVEN calendar zone (America/Chicago) differs from the
// item's stored zone (America/New_York), as after a governed calendar
// timezone change activates, so each assertion tells the two apart by the
// zone label beside the time.
//
// Test data only: every ID and name is fictional.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { displayTimeZone, formatDateTime } from '@/ui/format.js';
import { norm } from '../helpers/formatting.js';

const ORIGINAL_TZ = process.env.TZ;
// A machine zone no source below uses, so a browser-zone fallback shows.
const MACHINE_ZONE = 'Pacific/Kiritimati';

const PROGRAM_ZONE = 'America/Chicago';
const STORED_ZONE = 'America/New_York';
const ORG_ZONE = 'Asia/Karachi';

const BOOT = Object.freeze({
  settings: { organization: { name: 'Test Org', endorsementLine: 'Test line', supportContact: '', timezone: ORG_ZONE } },
  programCalendars: [
    { id: 'CAL-01TESTCAL0000000000000001', programCode: 'HAVEN', timezone: PROGRAM_ZONE },
    { id: 'CAL-01TESTCAL0000000000000002', programCode: 'PRG-WEST', timezone: 'America/Los_Angeles' },
  ],
});

// 15:00Z on Nov 16, 2026 is 10:00 AM EST in New York and 9:00 AM CST in Chicago.
const ACTIVATION_ISO = '2026-11-16T15:00:00.000Z';
const REQUESTED_ISO = '2026-11-10T14:30:00.000Z';
const DECIDED_ISO = '2026-11-11T17:00:00.000Z';

/** A scheduled SLA configuration request entered in New York time and activated. */
const REQUEST = Object.freeze({
  id: 'SCR-01TESTSCR0000000000000001',
  version: 4,
  programCode: 'HAVEN',
  subject: 'calendar',
  direct: false,
  requestReason: 'Move the business window to the new site hours.',
  requestedByUserId: 'USR-01TESTUSR0000000000000001',
  requestedAtIso: REQUESTED_ISO,
  status: 'activated',
  activationLocal: '2026-11-16T10:00',
  timezone: STORED_ZONE,
  activationAtIso: ACTIVATION_ISO,
  decision: { byUserId: 'USR-01TESTUSR0000000000000002', atIso: DECIDED_ISO, reason: 'Approved for the new site hours.' },
  activatedAtIso: ACTIVATION_ISO,
  effectiveFromIso: ACTIVATION_ISO,
  activationError: null,
  createdAtIso: REQUESTED_ISO,
  updatedAtIso: ACTIVATION_ISO,
});

/** A scheduled breach category change set with the same stored zone. */
const CHANGE_SET = Object.freeze({
  id: 'BCS-01TESTBCS0000000000000001',
  version: 3,
  programCode: 'HAVEN',
  status: 'approved',
  direct: false,
  requestReason: 'Add a category for missed callbacks.',
  requestedByUserId: 'USR-01TESTUSR0000000000000001',
  activationLocal: '2026-11-16T10:00',
  timezone: STORED_ZONE,
  activationAtIso: ACTIVATION_ISO,
  decision: { byUserId: 'USR-01TESTUSR0000000000000002', atIso: DECIDED_ISO, reason: 'Approved as written by the lead.' },
  activatedAtIso: null,
  effectiveFromIso: null,
  activationError: null,
  createdAtIso: REQUESTED_ISO,
  updatedAtIso: DECIDED_ISO,
});

/** A configuration history entry: no stored zone of its own. */
const HISTORY_ENTRY = Object.freeze({
  id: 'SCH-01TESTSCH0000000000000001',
  version: 1,
  programCode: 'HAVEN',
  subject: 'calendar',
  sourceCollection: 'slaConfigurationRequests',
  sourceId: REQUEST.id,
  activatedAtIso: ACTIVATION_ISO,
  effectiveFromIso: ACTIVATION_ISO,
  createdAtIso: ACTIVATION_ISO,
});

/** The value at a dotted path of the item ('decision.atIso'). */
const valueAt = (item, field) => field.split('.').reduce((value, key) => value?.[key], item);

/** The time of day of `field` as shown for the item, with its zone label. */
function shownTime(item, field, boot = BOOT) {
  const zone = displayTimeZone({ governanceItem: item, field }, boot);
  return norm(formatDateTime(valueAt(item, field), { timeZone: zone, variant: 'time', recordKey: `governance:${item.id}` }));
}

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

describe('UI-DS-TZ-004: governance item times (G205)', () => {
  // @spec UI-DS-TZ-004, UI-DS-TZ-011
  it("shows activationAtIso in the item's stored timezone, not the program's current calendar zone", () => {
    expect(displayTimeZone({ governanceItem: REQUEST, field: 'activationAtIso' }, BOOT)).toBe(STORED_ZONE);
    expect(shownTime(REQUEST, 'activationAtIso')).toBe('10:00 AM EST');
    expect(displayTimeZone({ governanceItem: CHANGE_SET, field: 'activationAtIso' }, BOOT)).toBe(STORED_ZONE);
    expect(shownTime(CHANGE_SET, 'activationAtIso')).toBe('10:00 AM EST');
  });

  // @spec UI-DS-TZ-004
  it("shows every other instant of a configuration request in the program's calendar zone from bootstrap", () => {
    const expected = {
      requestedAtIso: '8:30 AM CST',
      'decision.atIso': '11:00 AM CST',
      activatedAtIso: '9:00 AM CST',
      effectiveFromIso: '9:00 AM CST',
      createdAtIso: '8:30 AM CST',
      updatedAtIso: '9:00 AM CST',
    };
    for (const [field, time] of Object.entries(expected)) {
      expect(displayTimeZone({ governanceItem: REQUEST, field }, BOOT), field).toBe(PROGRAM_ZONE);
      expect(shownTime(REQUEST, field), field).toBe(time);
    }
  });

  // @spec UI-DS-TZ-004, UI-DS-TZ-011
  it('shows the same instant with a different zone label by field: the activation as entered, the activated time in the program zone', () => {
    expect(REQUEST.activatedAtIso).toBe(REQUEST.activationAtIso);
    expect(shownTime(REQUEST, 'activationAtIso')).toBe('10:00 AM EST');
    expect(shownTime(REQUEST, 'activatedAtIso')).toBe('9:00 AM CST');
  });

  // @spec UI-DS-TZ-004
  it("shows a change set's other instants in the program's calendar zone from bootstrap", () => {
    for (const field of ['decision.atIso', 'createdAtIso', 'updatedAtIso']) {
      expect(displayTimeZone({ governanceItem: CHANGE_SET, field }, BOOT), field).toBe(PROGRAM_ZONE);
    }
    expect(shownTime(CHANGE_SET, 'decision.atIso')).toBe('11:00 AM CST');
  });

  // @spec UI-DS-TZ-004
  it("shows configuration history entries in the program's calendar zone from bootstrap", () => {
    for (const field of ['activatedAtIso', 'effectiveFromIso', 'createdAtIso']) {
      expect(displayTimeZone({ governanceItem: HISTORY_ENTRY, field }, BOOT), field).toBe(PROGRAM_ZONE);
      expect(shownTime(HISTORY_ENTRY, field), field).toBe('9:00 AM CST');
    }
    expect(displayTimeZone({ programCode: HISTORY_ENTRY.programCode }, BOOT)).toBe(PROGRAM_ZONE);
  });

  // @spec UI-DS-TZ-004, UI-DS-TZ-011
  it('shows the activation of an item with a null timezone (activation on approval) in the program zone', () => {
    const onApproval = { ...REQUEST, activationLocal: null, timezone: null };
    expect(displayTimeZone({ governanceItem: onApproval, field: 'activationAtIso' }, BOOT)).toBe(PROGRAM_ZONE);
    expect(shownTime(onApproval, 'activationAtIso')).toBe('9:00 AM CST');
  });

  // @spec UI-DS-TZ-004, UI-DS-TZ-011
  it("reads the program zone from the bootstrap it is given, so a governed calendar change shows at the next bootstrap, and leaves the stored activation zone alone", () => {
    const changed = { ...BOOT, programCalendars: [{ programCode: 'HAVEN', timezone: 'America/Denver' }] };
    expect(displayTimeZone({ governanceItem: REQUEST, field: 'requestedAtIso' }, changed)).toBe('America/Denver');
    expect(shownTime(REQUEST, 'requestedAtIso', changed)).toBe('7:30 AM MST');
    expect(displayTimeZone({ governanceItem: REQUEST, field: 'activationAtIso' }, changed)).toBe(STORED_ZONE);
  });
});

describe('UI-DS-TZ-006: no fallback for governance items', () => {
  const isAbsent = (zone) => zone === null || zone === undefined;

  // @spec UI-DS-TZ-004, UI-DS-TZ-006
  it("gives no zone for a non-activation instant whose program is missing from bootstrap: not the item's stored zone, the organization zone or the browser zone", () => {
    const orphan = { ...REQUEST, programCode: 'PRG-GONE' };
    const zone = displayTimeZone({ governanceItem: orphan, field: 'requestedAtIso' }, BOOT);
    expect(isAbsent(zone)).toBe(true);
    expect([STORED_ZONE, ORG_ZONE, MACHINE_ZONE]).not.toContain(zone);
    expect(shownTime(orphan, 'requestedAtIso')).toBe('2:30 PM UTC (timezone missing)');
  });

  // @spec UI-DS-TZ-004, UI-DS-TZ-006, UI-DS-TZ-011
  it('gives no zone for the activation of an item with a null timezone whose program is missing from bootstrap', () => {
    const orphan = { ...REQUEST, programCode: 'PRG-GONE', activationLocal: null, timezone: null };
    const zone = displayTimeZone({ governanceItem: orphan, field: 'activationAtIso' }, BOOT);
    expect(isAbsent(zone)).toBe(true);
    expect(zone).not.toBe(ORG_ZONE);
  });

  // @spec UI-DS-TZ-004, UI-DS-TZ-011
  it('needs no bootstrap entry for an activation with a stored timezone', () => {
    const orphan = { ...REQUEST, programCode: 'PRG-GONE' };
    expect(displayTimeZone({ governanceItem: orphan, field: 'activationAtIso' }, BOOT)).toBe(STORED_ZONE);
  });
});
