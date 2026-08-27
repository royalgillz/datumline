// @vitest-environment node
//
// Master-data extraction (data-platform design, Starting Data: Archive and
// Seed, "Master-data extraction" table; Module Map, Scripts:
// scripts/seed/extract.mjs). extract reads the archive in a temporary
// repository-shaped tree and writes scripts/seed/haven-config.json there; the
// tests read that raw extraction, before any reviewer edit.
//
// Expected values are the facts of the archived V1.103 store (a copy of
// server/data.json and server/test-users.json): the HAVEN program, rubrics L1
// to L10 and Haven's weights, the four bands, flags RF-04, RF-07 and CF-03,
// the encounter types on Haven evaluations, SLA-HAVEN, Haven's ten breach
// categories, settings.timezone and the six test accounts. Field names follow
// the owning designs' create shapes (MDATA programs, rubrics, bands, flags and
// organization; SLA calendar and allowances; IAM users), read through the
// accessors in seed-archive-fixtures.js.
//
// Test data only: the V1.103 files hold test accounts and synthetic records.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { extract } from '../../../scripts/seed/extract.mjs';
import { ORGANIZATION_DEFAULTS } from '../../../src/domain/schemas/master-data.js';
import {
  bandsByKey,
  breachCategoriesOf,
  encounterTypeLabels,
  flagsOf,
  foldEncounterType,
  hashOf,
  isMandatoryReason,
  makeSeedArchiveTree,
  organizationOf,
  programOf,
  rawBandsOf,
  readJson,
  readSourceCopies,
  rubricsOf,
  slaCalendarOf,
  slaOf,
  usersOf,
  walkJson,
  weightsByCode,
  writeArchive,
} from '../../helpers/server/seed-archive-fixtures.js';

const RUBRIC_NAMES = Object.freeze({
  L1: 'Professionalism',
  L2: 'Active Listening and Empathy',
  L3: 'Tone, Pacing and Health Literacy',
  L4: 'Audio and Video Quality',
  L5: 'Program Knowledge and Call Structure',
  L6: 'Prescription Confirmation',
  L7: 'Objection Handling',
  L8: 'Risk Recognition and Escalation Handling',
  L9: 'Medication Concerns Within Clinical Boundaries',
  L10: 'Follow-Up Planning and Care Coordination',
});

const HAVEN_WEIGHTS = Object.freeze({ L1: 7, L2: 7, L3: 7, L4: 7, L5: 13, L6: 13, L7: 13, L8: 13, L9: 13, L10: 7 });

const HAVEN_BREACH_LABELS = Object.freeze([
  'Workload / Queue Volume',
  'Staffing / Coverage',
  'Reassignment Delay',
  'Missing Information',
  'Technical / System Issue',
  'Encounter or Recording Access Issue',
  'Awaiting Internal Clarification',
  'Process Error',
  'Other',
  'Test',
]);

const ACCOUNT_ROLES = Object.freeze({
  'admin@test.local': 'administrator',
  'qas@test.local': 'qas',
  'qalead@test.local': 'qa_lead',
  'operations@test.local': 'ops_personnel',
  'opslead@test.local': 'ops_lead',
  'director@test.local': 'program_director',
});

/** One extraction of the unmodified archive, shared by the read-only checks. */
let shared;
let config;
let archived;

beforeAll(async () => {
  shared = await makeSeedArchiveTree();
  await extract(shared.extractOptions);
  config = await readJson(shared.configPath);
  archived = await readSourceCopies();
});

afterAll(async () => {
  if (shared) await shared.cleanup();
});

/** Trees built by single tests, removed after each. */
let tree;
afterEach(async () => {
  if (tree) await tree.cleanup();
  tree = null;
});

describe('extract reads the archive and writes scripts/seed/haven-config.json', () => {
  // @spec DATA-EXTRACT-001
  it('writes a parsable haven-config.json under scripts/seed/', async () => {
    expect(config).toBeTypeOf('object');
    expect(programOf(config).code).toBe('HAVEN');
  });

  // @spec DATA-EXTRACT-001
  it('takes its values from the archive folder it is given, not from the tracked archive', async () => {
    tree = await makeSeedArchiveTree();
    await writeArchive(tree, {
      data: (doc) => ({
        ...doc,
        settings: { ...doc.settings, timezone: 'America/Chicago' },
        programs: doc.programs.map((p) =>
          p.code === 'HAVEN' ? { ...p, description: 'Archived description marker' } : p,
        ),
      }),
    });

    await extract(tree.extractOptions);

    const fromArchive = await readJson(tree.configPath);
    expect(programOf(fromArchive).description).toBe('Archived description marker');
    expect(organizationOf(fromArchive).timezone).toBe('America/Chicago');
    // The tracked archive still says otherwise.
    const { data } = await readSourceCopies();
    expect(data.programs.find((p) => p.code === 'HAVEN').description).toBe('Haven Medication Management Program');
    expect(data.settings.timezone).toBe('America/New_York');
  });
});

describe('program', () => {
  // @spec DATA-EXTRACT-002
  it('carries HAVEN with its name and description, the code as its ID', () => {
    const program = programOf(config);
    expect(program.code).toBe('HAVEN');
    expect(program.name).toBe('Haven');
    expect(program.description).toBe('Haven Medication Management Program');
    expect(program).not.toHaveProperty('id');
    expect(program).not.toHaveProperty('status');
    expect(config).not.toHaveProperty('programs');
  });

  // @spec DATA-EXTRACT-002
  it('carries no other program', () => {
    const text = JSON.stringify(config);
    expect(text).not.toContain('ARC Division');
    expect(text).not.toContain('"ARC"');
  });
});

describe('rubrics', () => {
  // @spec DATA-EXTRACT-003
  it('carries exactly L1 to L10 with their names and descriptions, in code order', () => {
    const rubrics = rubricsOf(config);
    expect(rubrics.map((r) => r.code)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10']);
    for (const rubric of rubrics) {
      expect(rubric.name).toBe(RUBRIC_NAMES[rubric.code]);
      expect(rubric).toHaveProperty('description', '');
    }
  });

  // @spec DATA-EXTRACT-003
  it("carries Haven's weights, totalling 100", () => {
    expect(weightsByCode(config)).toEqual({ ...HAVEN_WEIGHTS });
    expect(Object.values(weightsByCode(config)).reduce((a, b) => a + b, 0)).toBe(100);
  });

  // Every archived description is empty, so a marker shows the description is carried.
  // @spec DATA-EXTRACT-003
  it('carries the archived description of each rubric', async () => {
    expect(archived.data.rubrics.filter((r) => r.description !== '')).toEqual([]);
    tree = await makeSeedArchiveTree();
    await writeArchive(tree, {
      data: (doc) => ({
        ...doc,
        rubrics: doc.rubrics.map((r) => (r.code === 'L3' ? { ...r, description: 'Archived rubric description marker' } : r)),
      }),
    });

    await extract(tree.extractOptions);

    const rubrics = rubricsOf(await readJson(tree.configPath));
    expect(rubrics).toHaveLength(10);
    for (const rubric of rubrics) {
      expect(rubric.description).toBe(rubric.code === 'L3' ? 'Archived rubric description marker' : '');
    }
  });

  // @spec DATA-EXTRACT-003
  it('does not carry L11 "New Rubric", which Haven does not use', () => {
    const text = JSON.stringify(config);
    expect(rubricsOf(config).some((r) => r.code === 'L11')).toBe(false);
    expect(text).not.toContain('New Rubric');
    expect(text).not.toContain('"L11"');
  });

  // @spec DATA-EXTRACT-014
  it('writes rubrics without an ID', () => {
    for (const rubric of rubricsOf(config)) {
      expect(rubric).not.toHaveProperty('id');
      expect(rubric).not.toHaveProperty('rubricId');
    }
  });
});

describe('classification bands', () => {
  // @spec DATA-EXTRACT-004
  it('carries the four bands as numeric minimums 85, 75, 65 and 0 under the shared keys', () => {
    const bands = bandsByKey(config);
    expect(Object.keys(bands)).toEqual(['meets_standard', 'medium', 'high', 'critical']);
    expect(bands).toEqual({ meets_standard: 85, medium: 75, high: 65, critical: 0 });
    for (const min of Object.values(bands)) expect(typeof min).toBe('number');
  });

  // @spec DATA-EXTRACT-004
  it('drops the presentation fields tone, dot and label and the archived key "meets"', () => {
    const raw = rawBandsOf(config);
    const entries = Array.isArray(raw) ? raw : [raw];
    for (const entry of entries) {
      expect(entry).not.toHaveProperty('tone');
      expect(entry).not.toHaveProperty('dot');
      expect(entry).not.toHaveProperty('label');
    }
    const text = JSON.stringify(raw);
    expect(text).not.toContain('"meets"');
    expect(text).not.toContain('border-[');
    expect(text).not.toContain('Meets Standard');
  });
});

describe('flags', () => {
  // @spec DATA-EXTRACT-005
  it('carries RF-04 and RF-07 as Medium Red Flags and CF-03 as a Critical Failure, with kind and severity keys', () => {
    const byCode = Object.fromEntries(flagsOf(config).map((f) => [f.code, f]));
    expect(Object.keys(byCode).sort()).toEqual(['CF-03', 'RF-04', 'RF-07']);
    expect(byCode['RF-04']).toMatchObject({ kind: 'red_flag', severity: 'medium', name: 'Required confirmation incomplete' });
    expect(byCode['RF-07']).toMatchObject({ kind: 'red_flag', severity: 'medium', name: 'Escalation or follow-up gap' });
    expect(byCode['CF-03']).toMatchObject({
      kind: 'critical_failure',
      severity: 'critical',
      name: 'Unauthorized medication instruction',
    });
  });

  // @spec DATA-EXTRACT-005
  it('keeps no archived labels, type field or numeric ID on a flag', () => {
    for (const flag of flagsOf(config)) {
      expect(flag).not.toHaveProperty('type');
      expect(flag).not.toHaveProperty('id');
      expect(flag).not.toHaveProperty('programs');
    }
    const text = JSON.stringify(flagsOf(config));
    expect(text).not.toContain('Red Flag');
    expect(text).not.toContain('Critical Failure');
    expect(text).not.toContain('"Medium"');
  });
});

describe('encounter types', () => {
  // @spec DATA-EXTRACT-006, DATA-EXTRACT-017
  it('proposes two entries, folding case, spacing and punctuation variants and the follow-up forms into one', () => {
    const labels = encounterTypeLabels(config);
    expect(labels).toHaveLength(2);
    expect(labels.map(foldEncounterType).sort()).toEqual(['followup', 'qv']);
  });

  // @spec DATA-EXTRACT-006
  it('maps every archived Haven encounterType value, "Follow - up " and "F/U" included, to exactly one proposed entry', () => {
    const havenValues = [
      ...new Set(archived.data.evaluations.filter((e) => e.programCode === 'HAVEN').map((e) => e.encounterType)),
    ];
    expect(havenValues).toContain('Follow - up ');
    expect(havenValues).toContain('F/U');
    expect(havenValues).toContain('Follow Up');
    expect(havenValues).toContain('Follow up');

    // Follow, Follow Up and F/U are one type (DATA-EXTRACT-017).
    const group = (value) => (['follow', 'followup', 'fu'].includes(foldEncounterType(value)) ? 'followup' : foldEncounterType(value));
    const folded = encounterTypeLabels(config).map(group);
    for (const value of havenValues) {
      expect(folded.filter((f) => f === group(value))).toHaveLength(1);
    }
  });

  // @spec DATA-EXTRACT-006
  it('labels each entry with its most frequent written form, in first-seen order', () => {
    expect(encounterTypeLabels(config)).toEqual(['Follow Up', 'QV']);
  });

  // @spec DATA-EXTRACT-006
  it('labels a group with its first-seen written form when two forms tie', async () => {
    tree = await makeSeedArchiveTree();
    await writeArchive(tree, {
      data: (doc) => {
        const base = doc.evaluations.find((e) => e.programCode === 'HAVEN');
        return {
          ...doc,
          evaluations: [
            ...doc.evaluations.filter((e) => e.programCode !== 'HAVEN'),
            { ...base, id: 'EV-9101', encounterType: 'Intake visit' },
            { ...base, id: 'EV-9102', encounterType: 'INTAKE VISIT' },
            { ...base, id: 'EV-9103', encounterType: 'INTAKE VISIT' },
            { ...base, id: 'EV-9104', encounterType: 'Intake visit' },
          ],
        };
      },
    });

    await extract(tree.extractOptions);

    expect(encounterTypeLabels(await readJson(tree.configPath))).toEqual(['Intake visit']);
  });

  // @spec DATA-EXTRACT-006
  it('takes encounter types from Haven evaluations only', async () => {
    tree = await makeSeedArchiveTree();
    await writeArchive(tree, {
      data: (doc) => ({
        ...doc,
        evaluations: [
          ...doc.evaluations,
          { ...doc.evaluations[0], id: 'EV-9001', programCode: 'ARC', programName: 'ARC', encounterType: 'Intake Visit' },
        ],
      }),
    });

    await extract(tree.extractOptions);

    const labels = encounterTypeLabels(await readJson(tree.configPath));
    expect(labels).toHaveLength(2);
    expect(labels.map(foldEncounterType)).not.toContain('intakevisit');
  });
});

describe('SLA configuration', () => {
  // @spec DATA-EXTRACT-008
  it('carries the SLA-HAVEN calendar: America/New_York, 09:00 to 18:00, Monday to Friday', () => {
    expect(slaCalendarOf(config)).toEqual({
      timezone: 'America/New_York',
      start: '09:00',
      end: '18:00',
      workingDays: [1, 2, 3, 4, 5],
    });
  });

  // @spec DATA-EXTRACT-008
  it('carries the stage allowances under stage and severity keys', () => {
    expect(slaOf(config).allowancesBusinessHours).toEqual({
      qas_submission: 9,
      qas_rework: 9,
      qa_lead_review: { critical: 2, high: 9, medium: 18, meets_standard: 18 },
      ops_coaching: 9,
      qa_lead_verification: 9,
    });
  });

  // @spec DATA-EXTRACT-008
  it('keeps neither the V1.103 record ID nor the archived severity labels', () => {
    const sla = slaOf(config);
    expect(sla).not.toHaveProperty('id');
    const text = JSON.stringify(sla);
    expect(text).not.toContain('SLA-HAVEN');
    expect(text).not.toContain('Meets Standard');
    expect(text).not.toContain('"Critical"');
  });
});

describe('breach categories', () => {
  // @spec DATA-EXTRACT-009
  it("carries Haven's ten categories, the archived Test category still present before review", () => {
    const labels = breachCategoriesOf(config).map((c) => c.label);
    expect(labels).toHaveLength(10);
    expect([...labels].sort()).toEqual([...HAVEN_BREACH_LABELS].sort());
  });

  // @spec DATA-EXTRACT-009
  it('marks Other, and only Other, as the mandatory-reason category', () => {
    const categories = breachCategoriesOf(config);
    const mandatory = categories.filter(isMandatoryReason).map((c) => c.label);
    expect(mandatory).toEqual(['Other']);
  });

  // @spec DATA-EXTRACT-009
  it('carries no category of another program', () => {
    expect(breachCategoriesOf(config).some((c) => c.programCode && c.programCode !== 'HAVEN')).toBe(false);
    expect(JSON.stringify(breachCategoriesOf(config))).not.toContain('BREACH-ARC-');
  });
});

describe('organization settings', () => {
  // @spec DATA-EXTRACT-010
  it('maps the archived timezone to settings.organization.timezone', () => {
    expect(organizationOf(config).timezone).toBe('America/New_York');
  });

  // @spec DATA-EXTRACT-010
  it("carries name, endorsementLine and supportContact that pass updateOrganization's field rules", () => {
    const organization = organizationOf(config);
    expect(Object.keys(organization).sort()).toEqual(['endorsementLine', 'name', 'supportContact', 'timezone']);
    expect(typeof organization.name).toBe('string');
    expect(organization.name.length).toBeGreaterThanOrEqual(1);
    expect(organization.name.length).toBeLessThanOrEqual(60);
    expect(typeof organization.endorsementLine).toBe('string');
    expect(organization.endorsementLine.length).toBeGreaterThanOrEqual(1);
    expect(organization.endorsementLine.length).toBeLessThanOrEqual(80);
    expect(typeof organization.supportContact).toBe('string');
    expect(organization.supportContact.length).toBeLessThanOrEqual(200);
    expect(/[\r\n]/.test(organization.supportContact)).toBe(false);
  });

  // The V1.103 settings hold only timezone, so name, endorsementLine and
  // supportContact are MDATA's organization defaults for the reviewer to edit.
  // @spec DATA-EXTRACT-010
  it("takes the timezone from the archive and the other fields from MDATA's organization defaults", () => {
    expect(Object.keys(archived.data.settings)).toEqual(['timezone']);
    expect(organizationOf(config)).toEqual({
      name: ORGANIZATION_DEFAULTS.name,
      endorsementLine: ORGANIZATION_DEFAULTS.endorsementLine,
      supportContact: ORGANIZATION_DEFAULTS.supportContact,
      timezone: 'America/New_York',
    });
  });
});

describe('test accounts', () => {
  // @spec DATA-EXTRACT-011
  it('carries the six test accounts with their emails and role keys', () => {
    const users = usersOf(config);
    expect(users).toHaveLength(6);
    expect(Object.fromEntries(users.map((u) => [u.email, u.role]))).toEqual({ ...ACCOUNT_ROLES });
  });

  // @spec DATA-EXTRACT-011
  it('carries each account under its archived name and with its archived password hash', () => {
    const hashByEmail = Object.fromEntries(archived.users.map((u) => [u.email, u.passwordHash]));
    for (const user of usersOf(config)) {
      const source = archived.data.users.find((u) => u.email === user.email);
      expect(user.name).toBe(source.name);
      expect(hashOf(user)).toBe(hashByEmail[user.email]);
      expect(hashOf(user)).toMatch(/^\$2[aby]\$10\$/);
    }
  });

  // @spec DATA-EXTRACT-011
  it('carries no other archived user and no V1.103 user fields', () => {
    const emails = usersOf(config).map((u) => u.email);
    expect(emails).not.toContain('zero@test.local');
    expect(JSON.stringify(config)).not.toContain('zero@test.local');
    for (const user of usersOf(config)) {
      expect(user).not.toHaveProperty('id');
      expect(user).not.toHaveProperty('programs');
      expect(user).not.toHaveProperty('status');
    }
  });

  // @spec DATA-EXTRACT-012
  it('gives every account programCodes ["HAVEN"] except the Administrator, which gets none', () => {
    const byEmail = Object.fromEntries(usersOf(config).map((u) => [u.email, u.programCodes]));
    expect(byEmail).toEqual({
      'admin@test.local': [],
      'qas@test.local': ['HAVEN'],
      'qalead@test.local': ['HAVEN'],
      'operations@test.local': ['HAVEN'],
      'opslead@test.local': ['HAVEN'],
      'director@test.local': ['HAVEN'],
    });
  });
});

describe('no V1.103 numeric IDs in the extraction', () => {
  // @spec DATA-EXTRACT-014, DATA-EXTRACT-013
  it('holds no numeric id anywhere', () => {
    const numericIds = walkJson(config).filter(([, key, value]) => /^(?:id|.*Id)$/.test(key) && typeof value === 'number');
    expect(numericIds).toEqual([]);
  });
});
