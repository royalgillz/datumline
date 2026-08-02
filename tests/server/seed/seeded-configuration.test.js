// @vitest-environment node
// Seed tests (sub-slice 2h, area A3): the master data the seed generator
// writes, compared with the reviewed scripts/seed/haven-config.json and with
// the values the owning designs fix.
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-design.md, Starting Data:
//     Archive and Seed (Master-data extraction, Seed generator step 2 and 3);
//   - the master-data design: Program (rubrics, classificationBands as
//     `[{ key, minScore }]`, encounterTypes `[{ id, label, status }]`), Return
//     reason list (the default list), Flag definition, Care Navigator,
//     Snippet (findMrnLikeText), Organization settings, Starting Data;
//   - the SLA design: Program Business Calendar (holidays observed on Friday
//     or Monday, no half days), Allowances (the default allowances, which the
//     archived Haven allowances equal), Breach Category Governance (exactly
//     one `other` category; the defaults Workload, Awaiting information and
//     System issue), Starting Data and Build Slices;
//   - the recurrence design: Policy record and insertDefaultPolicy.
//
// The master-only seed (masterSeed) is used throughout; the full seed
// (fullSeed) only for the Care Navigator deactivated during the seeded window.
//
// Test data only: the seeded store is synthetic.

import { beforeAll, describe, expect, it } from 'vitest';

import { GIVEN_NAMES, SURNAMES } from '../../../scripts/seed/names.js';
import { CARE_NAVIGATOR_COUNT } from '../../../scripts/seed/plan.js';
import { findMrnLikeText } from '../../../src/domain/snippets.js';

import {
  breachCategoriesOf,
  encounterTypeLabels,
  isMandatoryReason,
  organizationOf,
  readJson,
  weightsByCode,
} from '../../helpers/server/seed-archive-fixtures.js';
import {
  ANCHOR_ISO,
  fullSeed,
  HAVEN_CONFIG_PATH,
  masterSeed,
  SEED_HOOK_TIMEOUT_MS,
  WINDOW_START_ISO,
} from '../../helpers/server/seed-runner.js';
import {
  auditEvents,
  breachCategoriesFor,
  calendarOf,
  prefixedUlidRe,
  recordById,
  records,
  seededAdmin,
  settingsRecord,
  slaConfigOf,
} from '../../helpers/server/seed-a3-store.js';

const FULL_SEED_TIMEOUT_MS = 600_000;

/** US federal holidays at their observed dates for 2025, 2026 and 2027 (anchor year 2026 and the years around it). */
const EXPECTED_HOLIDAY_DATES = Object.freeze([
  '2025-01-01', '2025-01-20', '2025-02-17', '2025-05-26', '2025-06-19', '2025-07-04',
  '2025-09-01', '2025-10-13', '2025-11-11', '2025-11-27', '2025-12-25',
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-05-25', '2026-06-19', '2026-07-03',
  '2026-09-07', '2026-10-12', '2026-11-11', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-05-31', '2027-06-18', '2027-07-05',
  '2027-09-06', '2027-10-11', '2027-11-11', '2027-11-25', '2027-12-24', '2027-12-31',
]);

/** The default allowances (SLA design, Allowances), which the archived SLA-HAVEN allowances equal. */
const EXPECTED_ALLOWANCES = Object.freeze({
  qas_submission: 9,
  qas_rework: 9,
  qa_lead_review: { critical: 2, high: 9, medium: 18, meets_standard: 18 },
  ops_coaching: 9,
  qa_lead_verification: 9,
});

/** MDATA's default return reason list (MDATA-RTN-002). */
const DEFAULT_RETURN_REASON_CODES = Object.freeze([
  'rating_too_high',
  'rating_too_low',
  'evidence_missing',
  'flag_wrong_or_missing',
  'na_misapplied',
  'rubric_ambiguous',
  'encounter_details_wrong',
]);

/** IDs the V1.103 store used for its SLA and recurrence records; none may reach the pilot store. */
const V1103_IDS = Object.freeze([
  'SLA-HAVEN',
  'SLA-ARC',
  'REQ-1790980169286-9lyenw',
  'BCS-1790980776171-yv8ncq',
  'RC-1790874258908-v098c',
  'RC-1790874258908-8ciuh',
  'RC-1790875047635-kg0lr',
]);

/** The prefix each SLA collection's IDs carry (SLA design, Store Collections). */
const SLA_PREFIXES = Object.freeze({
  programCalendars: 'CAL',
  programSlaConfigs: 'SLC',
  breachCategories: 'BRC',
  slaConfigurationRequests: 'SCR',
  breachCategoryChangeSets: 'BCS',
  slaConfigurationHistory: 'SCH',
  slaOwnerEpisodes: 'SOE',
});

let run;
let store;
let config;
let admin;

beforeAll(async () => {
  run = await masterSeed();
  store = run.document;
  config = await readJson(HAVEN_CONFIG_PATH);
  admin = seededAdmin(store);
}, SEED_HOOK_TIMEOUT_MS);

function haven() {
  return recordById(store, 'programs', 'HAVEN');
}

function havenCalendar() {
  return calendarOf(store, 'HAVEN');
}

function havenCategories() {
  return breachCategoriesFor(store, 'HAVEN');
}

/** The reviewed breach category labels, in the committed order, and those of the standard (non-Other) ones. */
function reviewedCategoryLabels() {
  const reviewed = breachCategoriesOf(config);
  return {
    all: reviewed.map((c) => c.label),
    standard: reviewed.filter((c) => !isMandatoryReason(c)).map((c) => c.label),
  };
}

function wordRe(word) {
  return new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
}

describe('seeded organization settings and program', () => {
  // @spec DATA-SEED-010, MDATA-SEED-005
  it('stores settings.organization equal to the reviewed organization settings', () => {
    const expected = organizationOf(config);
    expect(expected).toBeTruthy();
    expect(settingsRecord(store).organization).toEqual(expected);
  });

  // @spec MDATA-SEED-001, DATA-SEED-010, DATA-SEED-015
  it('creates HAVEN with the reviewed rubrics and weights, the bands 85, 75, 65 and 0, and status active', () => {
    const program = haven();
    expect(program).toBeTruthy();
    expect(program.status).toBe('active');
    expect(Object.fromEntries(program.rubrics.map((r) => [r.rubricCode, r.weight]))).toEqual(weightsByCode(config));
    expect(program.rubrics.map((r) => r.rubricCode)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10']);
    expect(program.rubrics.reduce((sum, r) => sum + r.weight, 0)).toBe(100);
    expect(program.classificationBands.map((b) => b.key)).toEqual(['meets_standard', 'medium', 'high', 'critical']);
    expect(Object.fromEntries(program.classificationBands.map((b) => [b.key, b.minScore]))).toEqual({
      meets_standard: 85,
      medium: 75,
      high: 65,
      critical: 0,
    });
    // The program's timezone lands in its calendar (MDATA-PLIFE-003).
    expect(havenCalendar().timezone).toBe('America/New_York');
    expect(records(store, 'programs').map((p) => p.id)).toEqual(['HAVEN']);
  });

  // @spec DATA-EXTRACT-007
  it('gives HAVEN exactly the reviewed encounter type list, in the committed order, every entry active', () => {
    const expectedLabels = encounterTypeLabels(config);
    expect(expectedLabels.length).toBeGreaterThan(0);
    const types = haven().encounterTypes;
    expect(types.map((t) => t.label)).toEqual(expectedLabels);
    for (const type of types) {
      expect(type.status).toBe('active');
      expect(type.id).toMatch(prefixedUlidRe('ENT'));
    }
  });

  // @spec MDATA-SEED-007
  it('gives HAVEN the seven default return reasons, all active, in the default order', () => {
    const reasons = haven().returnReasons;
    expect(reasons.map((r) => r.code)).toEqual(DEFAULT_RETURN_REASON_CODES);
    expect(reasons.map((r) => r.label)).toEqual([
      'Rating too high',
      'Rating too low',
      'Evidence missing',
      'Wrong or missing flag',
      'N/A misapplied',
      'Rubric ambiguous',
      'Encounter details wrong',
    ]);
    for (const reason of reasons) expect(reason.status).toBe('active');
  });

  // @spec MDATA-SEED-001
  it('creates RF-04 and RF-07 as medium Red Flags and CF-03 as a critical Critical Failure, each assigned to HAVEN only', () => {
    const byCode = Object.fromEntries(records(store, 'flags').map((f) => [f.code, f]));
    expect(Object.keys(byCode).sort()).toEqual(['CF-03', 'RF-04', 'RF-07']);
    expect(byCode['RF-04']).toMatchObject({ kind: 'red_flag', severity: 'medium', programCodes: ['HAVEN'], status: 'active' });
    expect(byCode['RF-07']).toMatchObject({ kind: 'red_flag', severity: 'medium', programCodes: ['HAVEN'], status: 'active' });
    expect(byCode['CF-03']).toMatchObject({ kind: 'critical_failure', severity: 'critical', programCodes: ['HAVEN'], status: 'active' });
    for (const flag of Object.values(byCode)) expect(flag.id).toMatch(prefixedUlidRe('FLG'));
  });
});

describe('seeded SLA calendar, configuration and breach categories', () => {
  // @spec DATA-SEED-014, SLA-SEED-002, SLA-SEED-001
  it('gives HAVEN the archived calendar with the US federal holidays of 2025 to 2027 at their observed dates and no half days', () => {
    const calendar = havenCalendar();
    expect(calendar).toMatchObject({
      timezone: 'America/New_York',
      businessStartLocal: '09:00',
      businessEndLocal: '18:00',
      workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
      holidaysCoveredThroughDate: '2027-12-31',
    });
    const dates = calendar.holidays.map((h) => h.holidayDate);
    expect([...dates].sort()).toEqual([...EXPECTED_HOLIDAY_DATES]);
    expect(dates).toHaveLength(34);
    for (const holiday of calendar.holidays) {
      // A full-day closure only: the holiday value is its date and label, nothing marks part of a day.
      expect(Object.keys(holiday).sort()).toEqual(['holidayDate', 'label']);
      expect(holiday.label.length).toBeGreaterThanOrEqual(2);
      expect(holiday.label.length).toBeLessThanOrEqual(60);
      // Observed dates never fall on a weekend.
      const weekday = new Date(`${holiday.holidayDate}T12:00:00Z`).getUTCDay();
      expect([0, 6]).not.toContain(weekday);
    }
  });

  // @spec DATA-SEED-011, SLA-SEED-001
  // The archived allowances equal the defaults, so only the calendar gets a
  // direct change (SLA design, Starting Data and Build Slices; decision F7).
  it('makes the calendar revision 2, activated by its direct request, and keeps the SLA configuration at revision 1', () => {
    const calendar = havenCalendar();
    const slaConfig = slaConfigOf(store, 'HAVEN');
    expect(calendar.revision).toBe(2);
    expect(slaConfig.revision).toBe(1);
    expect(recordById(store, 'slaConfigurationRequests', calendar.activatedByRequestId)).toMatchObject({
      subject: 'calendar',
      direct: true,
      status: 'activated',
    });
    expect(slaConfig.activatedByRequestId).toBeNull();
    expect(records(store, 'slaConfigurationRequests').filter((r) => r.subject === 'sla_config')).toEqual([]);
    expect(slaConfig.breachCategoriesRevision).toBe(2);
  });

  // @spec SLA-SEED-001
  it('gives HAVEN the default allowances', () => {
    const slaConfig = slaConfigOf(store, 'HAVEN');
    expect(slaConfig.allowancesBusinessHours).toEqual(EXPECTED_ALLOWANCES);
  });

  // @spec DATA-SEED-011
  it('makes the active HAVEN breach categories exactly the reviewed list, the standard ones in the committed order', () => {
    const reviewed = reviewedCategoryLabels();
    expect(reviewed.standard.length).toBeGreaterThan(0);
    expect(reviewed.all.filter((label) => !reviewed.standard.includes(label))).toEqual(['Other']);
    const active = havenCategories()
      .filter((c) => c.active === true)
      .sort((a, b) => a.order - b.order);
    expect(active.map((c) => c.label).sort()).toEqual([...reviewed.all].sort());
    expect(active.filter((c) => c.kind === 'standard').map((c) => c.label)).toEqual(reviewed.standard);
    expect(active.map((c) => c.label)).not.toContain('Test');
    for (const category of havenCategories()) expect(category.id).toMatch(prefixedUlidRe('BRC'));
  });

  // @spec DATA-SEED-012
  it('keeps the standard defaults Workload, Awaiting information and System issue, deactivated', () => {
    const byLabel = Object.fromEntries(havenCategories().map((c) => [c.label, c]));
    for (const label of ['Workload', 'Awaiting information', 'System issue']) {
      expect(byLabel[label]).toMatchObject({ label, kind: 'standard', active: false, programCode: 'HAVEN' });
    }
  });

  // @spec DATA-SEED-013
  it('holds exactly one other category for HAVEN, labelled Other and active', () => {
    const others = havenCategories().filter((c) => c.kind === 'other');
    expect(others).toHaveLength(1);
    expect(others[0]).toMatchObject({ label: 'Other', active: true });
    expect(havenCategories().filter((c) => c.label.toLowerCase() === 'other')).toHaveLength(1);
  });
});

describe('seeded Care Navigators and snippets', () => {
  // @spec DATA-SEED-017, MDATA-SEED-002
  it('creates the number of Care Navigators fixed in the plan, about ten, named from the fixed name lists and assigned to HAVEN', () => {
    expect(Number.isInteger(CARE_NAVIGATOR_COUNT)).toBe(true);
    expect(CARE_NAVIGATOR_COUNT).toBeGreaterThanOrEqual(8);
    expect(CARE_NAVIGATOR_COUNT).toBeLessThanOrEqual(12);
    const careNavigators = records(store, 'careNavigators');
    expect(careNavigators).toHaveLength(CARE_NAVIGATOR_COUNT);
    for (const cn of careNavigators) {
      expect(cn.id).toMatch(prefixedUlidRe('CN'));
      expect(cn.programCodes).toEqual(['HAVEN']);
      const [given, ...rest] = cn.name.split(' ');
      expect(GIVEN_NAMES).toContain(given);
      expect(SURNAMES).toContain(rest.join(' '));
    }
  });

  // @spec DATA-SEED-017, MDATA-SEED-002
  it(
    'deactivates exactly one Care Navigator during the seeded window through the deactivate action, in the full seed',
    async () => {
      const full = await fullSeed();
      const fullStore = full.document;
      const fullAdmin = seededAdmin(fullStore);
      const careNavigators = records(fullStore, 'careNavigators');
      expect(careNavigators).toHaveLength(CARE_NAVIGATOR_COUNT);
      const inactive = careNavigators.filter((cn) => cn.status === 'inactive');
      expect(inactive).toHaveLength(1);
      expect(inactive[0].deleted ?? null).toBeNull();

      const deactivations = auditEvents(fullStore).filter((e) => e.action === 'care_navigator.deactivated');
      expect(deactivations).toHaveLength(1);
      const event = deactivations[0];
      expect(event).toMatchObject({ entityType: 'care_navigator', entityId: inactive[0].id, actorUserId: fullAdmin.id, source: 'seed' });
      expect(Date.parse(event.atIso)).toBeGreaterThan(Date.parse(WINDOW_START_ISO));
      expect(Date.parse(event.atIso)).toBeLessThanOrEqual(Date.parse(ANCHOR_ISO));
    },
    FULL_SEED_TIMEOUT_MS,
  );

  // @spec MDATA-SEED-006
  it('creates a HAVEN snippet set with no MRN-like digit runs and no name from the seed name lists', () => {
    const snippets = records(store, 'snippets');
    expect(snippets.length).toBeGreaterThan(0);
    const names = [...GIVEN_NAMES, ...SURNAMES];
    expect(names.length).toBeGreaterThan(0);
    for (const snippet of snippets) {
      expect(snippet.programCode).toBe('HAVEN');
      expect(snippet.status).toBe('active');
      expect(snippet.id).toMatch(prefixedUlidRe('SNP'));
      expect(findMrnLikeText(snippet.title)).toEqual([]);
      expect(findMrnLikeText(snippet.body)).toEqual([]);
      for (const name of names) {
        expect({ id: snippet.id, name, inTitle: wordRe(name).test(snippet.title), inBody: wordRe(name).test(snippet.body) }).toEqual({
          id: snippet.id,
          name,
          inTitle: false,
          inBody: false,
        });
      }
    }
  });
});

describe('seeded recurrence policy and nothing carried from V1.103', () => {
  // @spec RECUR-SEED-002, RECUR-SEED-003
  it('inserts exactly one recurrence policy, the organization default, at revision 1 with the default values', () => {
    const policies = records(store, 'recurrencePolicies');
    expect(policies).toHaveLength(1);
    const [policy] = policies;
    expect(policy.programCode).toBeNull();
    expect(policy.id).toMatch(prefixedUlidRe('RCP'));
    expect(policy.revisions).toHaveLength(1);
    const [revision] = policy.revisions;
    expect(revision.id).toMatch(prefixedUlidRe('RCR'));
    expect(revision).toMatchObject({
      revisionNumber: 1,
      thresholds: { targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 },
      criticalOverride: { severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' },
      lookbackDays: null,
      createdByUserId: admin.id,
    });
    expect(policies.filter((p) => p.programCode !== null)).toEqual([]);
  });

  // @spec RECUR-SEED-001
  it('holds no recurrence case and no V1.103 recurrence case ID', () => {
    expect(records(store, 'recurrenceCases')).toEqual([]);
    for (const id of V1103_IDS.filter((v) => v.startsWith('RC-'))) expect(run.text).not.toContain(id);
  });

  // @spec SLA-SEED-004
  it('converts no SLA data from V1.103: every SLA record has a registered prefix and ULID, no V1.103 SLA ID appears, and no attempt exists', () => {
    for (const [collection, prefix] of Object.entries(SLA_PREFIXES)) {
      for (const record of records(store, collection)) expect(record.id).toMatch(prefixedUlidRe(prefix));
    }
    for (const id of V1103_IDS.filter((v) => !v.startsWith('RC-'))) expect(run.text).not.toContain(id);
    expect(run.text).not.toMatch(/BREACH-(HAVEN|ARC)-\d/);
    expect(records(store, 'programSlaConfigs').map((c) => c.programCode)).toEqual(['HAVEN']);
    expect(records(store, 'programCalendars').map((c) => c.programCode)).toEqual(['HAVEN']);
    expect(records(store, 'slaOwnerEpisodes')).toEqual([]);
    expect(records(store, 'evaluations')).toEqual([]);
  });
});
