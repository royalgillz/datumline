// @vitest-environment node
//
// Server tests for SLA's program initialization (sub-slice 2c):
// `initializeProgramSla(tx, { programCode, timezone, actorUserId, now })`
// from server/services/sla/initialize.js, run inside `repo.transact` on a
// repository whose registry assembles the `data` component, the real `sla`
// component, a stub MDATA sibling (the `programs` collection and
// `mdata.programByCode`) and a minimal stub IAM sibling (only
// `iam.declarePermissions`, in case SLA declares its action permissions at
// registration).
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Store Collections: `programCalendars` (`CAL-<ULID>`),
//     `programSlaConfigs` (`SLC-<ULID>`), `breachCategories` (`BRC-<ULID>`),
//     one calendar and one configuration per program, unique by `programCode`;
//   - Program Business Calendar: the field table (`programCode`, `revision`,
//     `timezone`, `businessStartLocal`, `businessEndLocal`, `workingDays`,
//     `holidays`, `holidaysCoveredThroughDate`, `effectiveFromIso`,
//     `activatedByRequestId`), defaults America/New_York, 09:00 to 18:00,
//     mon to fri; the business-day length is derived and never stored;
//     US federal holidays for the current and next year from
//     `usFederalHolidays`, covered through December 31 of the next year;
//     "the current year" is the year of `now` read in the new calendar's
//     timezone, and an observed date belongs to the list of the year in which
//     it falls (2027-12-31, the observed New Year's Day of 2028, is in the
//     2027 list) (Holidays, and the Decisions rows "Observed New Year's Day
//     across a year boundary" and "Current year of a new calendar");
//   - Allowances and Alert Thresholds: `allowancesBusinessHours` keyed by
//     stage, with `qa_lead_review` keyed by severity (the path
//     `allowancesBusinessHours.qa_lead_review.critical` appears in SLA
//     Configuration Governance), defaults 9 / 9 / 2-9-18-18 / 9 / 9;
//     `alertPolicy` `{ dueSoonRemainingFraction: 0.5,
//     followUpAfterOverdueBusinessHours: null }`;
//   - Breach Category Governance: `{ id, programCode, label, active, order,
//     kind }`, defaults Workload 1, Awaiting information 2, System issue 3
//     (standard, active), Other 4 (kind other, always active);
//   - Interfaces, Server functions: `program_calendar.revised` and
//     `program_sla_config.revised` audit events with the actor; any failure
//     fails the whole transaction;
// and docs/intent/data-platform/data-platform-design.md: Record envelope
// (version 1, createdAtIso the commit time, createdByUserId the actor),
// Audit action codes (entityType is the lower_snake_case singular), Module
// contracts (repo.transact resolves to { value, commit } and rejects, writing
// nothing, when commit validation fails; natural keys are checked across every
// record of a collection at commit, `INTEGRITY_VIOLATION` with
// `details.invariant`).
//
// Assumptions where no design fixes the detail: `now` is passed as `tx.now`
// (the transaction's ISO instant); the natural-key failure is the
// repository's `unique_key` invariant on the collection whose key is taken.
//
// Test data only. Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { register as registerSla } from '../../../server/components/sla.js';
import { initializeProgramSla } from '../../../server/services/sla/initialize.js';
import { usFederalHolidays } from '../../../src/domain/calendars.js';

import { createStubMdata } from '../../helpers/server/iam-test-server.js';
import { buildDocument, TEST_USER } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { buildRepoOnly, dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const slaComponent = Object.freeze({ key: 'sla', register: registerSla });

/** A stub IAM sibling that only accepts permission declarations. */
const stubIamPermissions = Object.freeze({
  key: 'iam',
  register(platform) {
    platform.provide('iam.declarePermissions', () => {});
  },
});

const ADMIN = TEST_USER.admin;
const ADMIN_ACTOR = Object.freeze({
  userId: ADMIN.id,
  name: ADMIN.name,
  role: 'administrator',
  programCodes: [],
  isAdministrator: true,
  capabilities: [],
  sessionId: null,
  provider: 'seed',
});

const CAL_RE = /^CAL-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const SLC_RE = /^SLC-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const BRC_RE = /^BRC-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const AUD_RE = /^AUD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const EARLIER_ISO = '2026-01-15T15:00:00.000Z';

const ENVELOPE_KEYS = ['createdAtIso', 'createdByUserId', 'id', 'updatedAtIso', 'updatedByUserId', 'version'];

const CALENDAR_KEYS = [
  ...ENVELOPE_KEYS,
  'activatedByRequestId',
  'businessEndLocal',
  'businessStartLocal',
  'effectiveFromIso',
  'holidays',
  'holidaysCoveredThroughDate',
  'programCode',
  'revision',
  'timezone',
  'workingDays',
].sort();

const SLA_CONFIG_KEYS = [
  ...ENVELOPE_KEYS,
  'activatedByRequestId',
  'alertPolicy',
  'allowancesBusinessHours',
  'breachCategoriesRevision',
  'effectiveFromIso',
  'programCode',
  'revision',
].sort();

const DEFAULT_ALLOWANCES = Object.freeze({
  qas_submission: 9,
  qas_rework: 9,
  qa_lead_review: { critical: 2, high: 9, medium: 18, meets_standard: 18 },
  ops_coaching: 9,
  qa_lead_verification: 9,
});

const DEFAULT_ALERT_POLICY = Object.freeze({ dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null });

// The observed US federal holiday dates of 2026 and 2027 (Saturday on the
// Friday before, Sunday on the Monday after). 2027 also lists 2027-12-31, the
// observed day of Saturday 2028-01-01 (SLA design, Holidays; SLA-CAL-018).
const FEDERAL_2026 = [
  '2026-01-01',
  '2026-01-19',
  '2026-02-16',
  '2026-05-25',
  '2026-06-19',
  '2026-07-03',
  '2026-09-07',
  '2026-10-12',
  '2026-11-11',
  '2026-11-26',
  '2026-12-25',
];
const FEDERAL_2027 = [
  '2027-01-01',
  '2027-01-18',
  '2027-02-15',
  '2027-05-31',
  '2027-06-18',
  '2027-07-05',
  '2027-09-06',
  '2027-10-11',
  '2027-11-11',
  '2027-11-25',
  '2027-12-24',
  '2027-12-31',
];

function storedProgram(code, name) {
  return {
    id: code,
    version: 1,
    createdAtIso: EARLIER_ISO,
    createdByUserId: ADMIN.id,
    updatedAtIso: EARLIER_ISO,
    updatedByUserId: ADMIN.id,
    name,
    status: 'inactive',
  };
}

function orphanCalendar(programCode) {
  return {
    id: `CAL-${testUlid(901)}`,
    version: 1,
    createdAtIso: EARLIER_ISO,
    createdByUserId: null,
    updatedAtIso: EARLIER_ISO,
    updatedByUserId: null,
    programCode,
    revision: 1,
    timezone: 'America/New_York',
    businessStartLocal: '09:00',
    businessEndLocal: '18:00',
    workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
    holidays: [],
    holidaysCoveredThroughDate: '2027-12-31',
    effectiveFromIso: EARLIER_ISO,
    activatedByRequestId: null,
  };
}

function orphanSlaConfig(programCode) {
  return {
    id: `SLC-${testUlid(902)}`,
    version: 1,
    createdAtIso: EARLIER_ISO,
    createdByUserId: null,
    updatedAtIso: EARLIER_ISO,
    updatedByUserId: null,
    programCode,
    revision: 1,
    allowancesBusinessHours: structuredClone(DEFAULT_ALLOWANCES),
    alertPolicy: { ...DEFAULT_ALERT_POLICY },
    breachCategoriesRevision: 1,
    effectiveFromIso: EARLIER_ISO,
    activatedByRequestId: null,
  };
}

/**
 * A repository on the memory store with the SLA component assembled and the
 * program HAVEN already stored (so a reference from SLA records resolves).
 */
async function buildSlaRepo({ calendars = [], slaConfigs = [], clockIso = START_ISO } = {}) {
  const document = buildDocument(
    {
      programs: [storedProgram('HAVEN', 'Haven')],
      programCalendars: calendars,
      programSlaConfigs: slaConfigs,
      breachCategories: [],
    },
    { fixtureCollections: false },
  );
  return buildRepoOnly({
    document,
    registryComponents: [dataComponent, stubIamPermissions, createStubMdata(), slaComponent],
    clock: createManualClock(clockIso),
  });
}

function initialize(repo, { programCode = 'HAVEN', timezone = 'America/New_York', before } = {}) {
  return repo.transact(
    async (tx) => {
      if (before) await before(tx);
      await initializeProgramSla(tx, { programCode, timezone, actorUserId: ADMIN.id, now: tx.now });
      return null;
    },
    { actor: ADMIN_ACTOR, source: 'user', requestId: 'req-sla-init-1' },
  );
}

function onlyFor(repo, collection, programCode) {
  return repo.list(collection, {}).filter((r) => r.programCode === programCode);
}

function datesOf(holidays) {
  return holidays.map((h) => (typeof h === 'string' ? h : h.holidayDate));
}

function byDate(a, b) {
  return a.holidayDate < b.holidayDate ? -1 : a.holidayDate > b.holidayDate ? 1 : 0;
}

async function expectRejectedAtKey(promise, collection) {
  let caught = null;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught, 'initializeProgramSla should fail the transaction').not.toBeNull();
  expect(caught.code).toBe('INTEGRITY_VIOLATION');
  expect(caught.status).toBe(500);
  expect(caught.details).toMatchObject({ invariant: 'unique_key', collection });
  return caught;
}

describe('initializeProgramSla: program calendar', () => {
  // @spec SLA-INIT-001, SLA-CAL-001, SLA-CAL-010
  it('creates one programCalendars record CAL-<ULID> at revision 1 with the default window and working days', async () => {
    const { repo } = await buildSlaRepo();
    const { commit } = await initialize(repo);

    expect(commit).not.toBeNull();
    const calendars = onlyFor(repo, 'programCalendars', 'HAVEN');
    expect(calendars).toHaveLength(1);
    const calendar = calendars[0];
    expect(calendar.id).toMatch(CAL_RE);
    expect(calendar.version).toBe(1);
    expect(calendar.revision).toBe(1);
    expect(calendar.programCode).toBe('HAVEN');
    expect(calendar.timezone).toBe('America/New_York');
    expect(calendar.businessStartLocal).toBe('09:00');
    expect(calendar.businessEndLocal).toBe('18:00');
    expect(calendar.workingDays).toEqual(['mon', 'tue', 'wed', 'thu', 'fri']);
    expect(commit.changes).toContainEqual({ collection: 'programCalendars', id: calendar.id, version: 1, op: 'created' });
  });

  // @spec SLA-INIT-001, SLA-CAL-013
  it('stamps the envelope and effectiveFromIso with the commit time, the actor as creator, and activatedByRequestId null', async () => {
    const { repo } = await buildSlaRepo();
    await initialize(repo);

    const [calendar] = onlyFor(repo, 'programCalendars', 'HAVEN');
    expect(calendar.createdAtIso).toBe(START_ISO);
    expect(calendar.updatedAtIso).toBe(START_ISO);
    expect(calendar.createdByUserId).toBe(ADMIN.id);
    expect(calendar.updatedByUserId).toBe(ADMIN.id);
    expect(calendar.effectiveFromIso).toBe(START_ISO);
    expect(calendar.activatedByRequestId).toBeNull();
  });

  // @spec SLA-INIT-001
  it('uses the timezone it is given', async () => {
    const { repo } = await buildSlaRepo();
    await initialize(repo, { timezone: 'Asia/Karachi' });

    const [calendar] = onlyFor(repo, 'programCalendars', 'HAVEN');
    expect(calendar.timezone).toBe('Asia/Karachi');
    expect(calendar.businessStartLocal).toBe('09:00');
    expect(calendar.businessEndLocal).toBe('18:00');
  });

  // @spec SLA-CAL-010
  it('uses America/New_York when no timezone is given', async () => {
    const { repo } = await buildSlaRepo();
    await initialize(repo, { timezone: undefined });

    const [calendar] = onlyFor(repo, 'programCalendars', 'HAVEN');
    expect(calendar.timezone).toBe('America/New_York');
  });

  // @spec SLA-CAL-011
  it('stores no business-day length: the calendar holds exactly the designed fields', async () => {
    const { repo } = await buildSlaRepo();
    await initialize(repo);

    const [calendar] = onlyFor(repo, 'programCalendars', 'HAVEN');
    expect(Object.keys(calendar).sort()).toEqual(CALENDAR_KEYS);
    for (const key of Object.keys(calendar)) expect(key).not.toMatch(/length|dayHours|hoursPerDay|businessHours/i);
  });

  // @spec SLA-INIT-002
  it('loads the 2026 and 2027 federal holidays from usFederalHolidays and covers holidays through 2027-12-31', async () => {
    const { repo } = await buildSlaRepo();
    await initialize(repo);

    const [calendar] = onlyFor(repo, 'programCalendars', 'HAVEN');
    expect(calendar.holidaysCoveredThroughDate).toBe('2027-12-31');
    const dates = datesOf(calendar.holidays);
    for (const date of [...FEDERAL_2026, ...FEDERAL_2027]) expect(dates).toContain(date);
    expect(dates.every((d) => d >= '2026-01-01' && d <= '2027-12-31')).toBe(true);
    expect(new Set(dates).size).toBe(dates.length);

    const expected = [...usFederalHolidays(2026), ...usFederalHolidays(2027)];
    expect(dates.slice().sort()).toEqual(datesOf(expected).sort());
    if (typeof expected[0] === 'object') {
      expect([...calendar.holidays].sort(byDate)).toEqual([...expected].sort(byDate));
    }
  });

  // @spec SLA-INIT-002
  it('reads the current year from now: on 2027-06-15 it loads 2027 and 2028 and covers through 2028-12-31', async () => {
    const { repo } = await buildSlaRepo({ clockIso: '2027-06-15T15:00:00.000Z' });
    await initialize(repo);

    const [calendar] = onlyFor(repo, 'programCalendars', 'HAVEN');
    expect(calendar.holidaysCoveredThroughDate).toBe('2028-12-31');
    const dates = datesOf(calendar.holidays);
    for (const date of FEDERAL_2027) expect(dates).toContain(date);
    expect(dates).toContain('2028-07-04');
    expect(dates).toContain('2028-11-23');
    expect(dates.some((d) => d.startsWith('2026-'))).toBe(false);
    expect(dates.slice().sort()).toEqual(datesOf([...usFederalHolidays(2027), ...usFederalHolidays(2028)]).sort());
    expect(calendar.effectiveFromIso).toBe('2027-06-15T15:00:00.000Z');
  });

  // @spec SLA-INIT-002, SLA-CAL-018
  it('includes 2027-12-31, the observed New Year of 2028, so the holidays are complete through holidaysCoveredThroughDate', async () => {
    const { repo } = await buildSlaRepo();
    await initialize(repo);

    const [calendar] = onlyFor(repo, 'programCalendars', 'HAVEN');
    const dates = datesOf(calendar.holidays);
    expect(dates).toContain('2027-12-31');
    expect(dates).toHaveLength(FEDERAL_2026.length + FEDERAL_2027.length);
  });

  // @spec SLA-INIT-002
  it('reads the current year in the calendar timezone: 2027-01-01T03:00Z is still 2026 in New York', async () => {
    // 2027-01-01T03:00Z is 2026-12-31 22:00 in New York.
    const { repo } = await buildSlaRepo({ clockIso: '2027-01-01T03:00:00.000Z' });
    await initialize(repo, { timezone: 'America/New_York' });

    const [calendar] = onlyFor(repo, 'programCalendars', 'HAVEN');
    expect(calendar.holidaysCoveredThroughDate).toBe('2027-12-31');
    const dates = datesOf(calendar.holidays);
    expect(dates.slice().sort()).toEqual(datesOf([...usFederalHolidays(2026), ...usFederalHolidays(2027)]).sort());
    for (const date of FEDERAL_2026) expect(dates).toContain(date);
  });

  // @spec SLA-INIT-002
  it('reads the current year in the calendar timezone: 2026-12-31T20:00Z is already 2027 in Karachi', async () => {
    // 2026-12-31T20:00Z is 2027-01-01 01:00 in Karachi (UTC+5).
    const { repo } = await buildSlaRepo({ clockIso: '2026-12-31T20:00:00.000Z' });
    await initialize(repo, { timezone: 'Asia/Karachi' });

    const [calendar] = onlyFor(repo, 'programCalendars', 'HAVEN');
    expect(calendar.timezone).toBe('Asia/Karachi');
    expect(calendar.holidaysCoveredThroughDate).toBe('2028-12-31');
    const dates = datesOf(calendar.holidays);
    expect(dates.slice().sort()).toEqual(datesOf([...usFederalHolidays(2027), ...usFederalHolidays(2028)]).sort());
    expect(dates.some((d) => d.startsWith('2026-'))).toBe(false);
  });
});

describe('initializeProgramSla: SLA configuration and breach categories', () => {
  // @spec SLA-INIT-003, SLA-ALLOW-001
  it('creates one programSlaConfigs record SLC-<ULID> at revision 1 with the default allowances, alert policy and breachCategoriesRevision 1', async () => {
    const { repo } = await buildSlaRepo();
    const { commit } = await initialize(repo);

    const configs = onlyFor(repo, 'programSlaConfigs', 'HAVEN');
    expect(configs).toHaveLength(1);
    const config = configs[0];
    expect(config.id).toMatch(SLC_RE);
    expect(config.version).toBe(1);
    expect(config.revision).toBe(1);
    expect(config.breachCategoriesRevision).toBe(1);
    expect(config.allowancesBusinessHours).toEqual(DEFAULT_ALLOWANCES);
    expect(config.alertPolicy).toEqual(DEFAULT_ALERT_POLICY);
    expect(config.effectiveFromIso).toBe(START_ISO);
    expect(config.activatedByRequestId).toBeNull();
    expect(config.createdAtIso).toBe(START_ISO);
    expect(config.createdByUserId).toBe(ADMIN.id);
    expect(Object.keys(config).sort()).toEqual(SLA_CONFIG_KEYS);
    expect(commit.changes).toContainEqual({ collection: 'programSlaConfigs', id: config.id, version: 1, op: 'created' });
  });

  // @spec SLA-INIT-004
  it('creates the four default breach categories: Workload, Awaiting information, System issue (standard, active) and Other (kind other)', async () => {
    const { repo } = await buildSlaRepo();
    await initialize(repo);

    const categories = onlyFor(repo, 'breachCategories', 'HAVEN').sort((a, b) => a.order - b.order);
    expect(categories.map(({ label, order, kind, active }) => ({ label, order, kind, active }))).toEqual([
      { label: 'Workload', order: 1, kind: 'standard', active: true },
      { label: 'Awaiting information', order: 2, kind: 'standard', active: true },
      { label: 'System issue', order: 3, kind: 'standard', active: true },
      { label: 'Other', order: 4, kind: 'other', active: true },
    ]);
    for (const category of categories) {
      expect(category.id).toMatch(BRC_RE);
      expect(category.version).toBe(1);
      expect(category.programCode).toBe('HAVEN');
      expect(category.createdAtIso).toBe(START_ISO);
      expect(category.createdByUserId).toBe(ADMIN.id);
    }
    expect(new Set(categories.map((c) => c.id)).size).toBe(4);
    expect(categories.filter((c) => c.kind === 'other')).toHaveLength(1);
  });

  // @spec SLA-INIT-005
  it('writes program_calendar.revised and program_sla_config.revised with the actor in the same commit', async () => {
    const { repo } = await buildSlaRepo();
    const { commit } = await initialize(repo);

    const [calendar] = onlyFor(repo, 'programCalendars', 'HAVEN');
    const [config] = onlyFor(repo, 'programSlaConfigs', 'HAVEN');
    const events = repo.list('auditEvents', {});
    const calendarEvents = events.filter((e) => e.action === 'program_calendar.revised');
    const configEvents = events.filter((e) => e.action === 'program_sla_config.revised');
    expect(calendarEvents).toHaveLength(1);
    expect(configEvents).toHaveLength(1);

    expect(calendarEvents[0]).toMatchObject({
      action: 'program_calendar.revised',
      entityType: 'program_calendar',
      entityId: calendar.id,
      programCode: 'HAVEN',
      actorUserId: ADMIN.id,
      atIso: START_ISO,
      source: 'user',
    });
    expect(configEvents[0]).toMatchObject({
      action: 'program_sla_config.revised',
      entityType: 'program_sla_config',
      entityId: config.id,
      programCode: 'HAVEN',
      actorUserId: ADMIN.id,
      atIso: START_ISO,
      source: 'user',
    });
    expect(calendarEvents[0].id).toMatch(AUD_RE);
    expect(commit.auditEventIds).toContain(calendarEvents[0].id);
    expect(commit.auditEventIds).toContain(configEvents[0].id);
  });

  // @spec SLA-INIT-001, SLA-INIT-003, SLA-INIT-004
  it('writes all SLA records for the program in one commit (one storeRev step)', async () => {
    const { repo } = await buildSlaRepo();
    const before = repo.storeRev();
    const { commit } = await initialize(repo);

    expect(repo.storeRev()).toBe(before + 1);
    expect(commit.storeRev).toBe(before + 1);
    const created = commit.changes.filter((c) => c.op === 'created');
    expect(created.filter((c) => c.collection === 'programCalendars')).toHaveLength(1);
    expect(created.filter((c) => c.collection === 'programSlaConfigs')).toHaveLength(1);
    expect(created.filter((c) => c.collection === 'breachCategories')).toHaveLength(4);
  });
});

describe('initializeProgramSla: failure fails the whole transaction', () => {
  // @spec SLA-INIT-006, SLA-CAL-001
  it('fails at the programCalendars natural key when the program already has a calendar, and writes nothing', async () => {
    const orphan = orphanCalendar('HAVEN');
    const { repo } = await buildSlaRepo({ calendars: [orphan] });
    const before = repo.storeRev();

    await expectRejectedAtKey(initialize(repo), 'programCalendars');

    expect(repo.storeRev()).toBe(before);
    expect(repo.list('programCalendars', {})).toEqual([orphan]);
    expect(repo.list('programSlaConfigs', {})).toEqual([]);
    expect(repo.list('breachCategories', {})).toEqual([]);
    expect(repo.list('auditEvents', {}).filter((e) => e.programCode === 'HAVEN')).toEqual([]);
  });

  // @spec SLA-INIT-006, SLA-ALLOW-001
  it('fails at the programSlaConfigs natural key when the program already has an SLA configuration, and writes nothing', async () => {
    const orphan = orphanSlaConfig('HAVEN');
    const { repo } = await buildSlaRepo({ slaConfigs: [orphan] });
    const before = repo.storeRev();

    await expectRejectedAtKey(initialize(repo), 'programSlaConfigs');

    expect(repo.storeRev()).toBe(before);
    expect(repo.list('programCalendars', {})).toEqual([]);
    expect(repo.list('programSlaConfigs', {})).toEqual([orphan]);
    expect(repo.list('breachCategories', {})).toEqual([]);
    expect(repo.list('auditEvents', {})).toEqual([]);
  });

  // @spec SLA-INIT-006
  it("rolls back the caller's own writes: a program inserted earlier in the transaction is not stored", async () => {
    const { repo } = await buildSlaRepo({ calendars: [orphanCalendar('NEWP')] });
    const before = repo.storeRev();

    const attempt = initialize(repo, {
      programCode: 'NEWP',
      before: async (tx) => {
        await tx.insert('programs', { id: 'NEWP', name: 'New Program', status: 'inactive' });
        await tx.appendAudit({ action: 'program.created', entityType: 'program', entityId: 'NEWP', programCode: 'NEWP', details: {} });
      },
    });
    await expectRejectedAtKey(attempt, 'programCalendars');

    expect(repo.storeRev()).toBe(before);
    expect(repo.get('programs', 'NEWP')).toBeNull();
    expect(onlyFor(repo, 'programSlaConfigs', 'NEWP')).toEqual([]);
    expect(onlyFor(repo, 'breachCategories', 'NEWP')).toEqual([]);
    expect(repo.list('auditEvents', {})).toEqual([]);
  });

  // @spec SLA-CAL-001, SLA-ALLOW-001
  it('keeps one calendar and one configuration per program: a second program gets its own pair', async () => {
    const { repo } = await buildSlaRepo();
    await initialize(repo);
    await initialize(repo, {
      programCode: 'NEWP',
      before: async (tx) => {
        await tx.insert('programs', { id: 'NEWP', name: 'New Program', status: 'inactive' });
      },
    });

    expect(onlyFor(repo, 'programCalendars', 'HAVEN')).toHaveLength(1);
    expect(onlyFor(repo, 'programCalendars', 'NEWP')).toHaveLength(1);
    expect(onlyFor(repo, 'programSlaConfigs', 'HAVEN')).toHaveLength(1);
    expect(onlyFor(repo, 'programSlaConfigs', 'NEWP')).toHaveLength(1);
    expect(onlyFor(repo, 'breachCategories', 'NEWP')).toHaveLength(4);
    expect(repo.list('programCalendars', {})).toHaveLength(2);
  });
});
