// @vitest-environment node
//
// The committed, reviewed scripts/seed/haven-config.json and what a
// master-only seed makes of it (data-platform design, Starting Data: Archive
// and Seed: "The committed file contains no evaluation, patient or Care
// Navigator data", "the reviewer removes test artifacts (such as the archived
// category labeled "Test") in the committed file", "No V1.103 record is
// migrated or loaded", and the Seed generator's `--master-only` scope).
//
// The committed file is read where it lives; nothing here writes it. The
// master-only store is seed-runner.js's masterSeed(): the real
// scripts/seed/generate.mjs with `--master-only`, the default seed and anchor,
// written to a temporary directory, so no repository file is written.
// Archived identifiers to look for are taken at test time from the archive
// (or from server/data.json when the archive has not been taken yet), read
// only.
//
// Test data only: the V1.103 files hold test accounts and synthetic records.

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  ARCHIVE_DATA_NAME,
  HAVEN_CONFIG_REL,
  REAL_SOURCES,
  REPO_ROOT,
  RUBRIC_ID_RE,
  USER_ID_RE,
  breachCategoriesOf,
  isMandatoryReason,
  readJson,
  sourceFilesUnder,
  stripComments,
  usersOf,
  walkJson,
} from '../../helpers/server/seed-archive-fixtures.js';
import { SEED_HOOK_TIMEOUT_MS, fullSeed, masterSeed } from '../../helpers/server/seed-runner.js';

const COMMITTED_PATH = path.join(REPO_ROOT, ...HAVEN_CONFIG_REL.split('/'));
const ARCHIVE_PATH = path.join(REPO_ROOT, 'server', 'archive', ARCHIVE_DATA_NAME);

/** Keys that would carry evaluation, patient or Care Navigator data. */
const ACTIVITY_KEY_RE =
  /^(?:evaluations?|patients?|patient|careNavigators?|careNavigatorId|cnId|cn|mrn|mrns|encounterDateTime|sourceReference|qasId|auditEvents|notifications|notificationLedger|recurrenceCases|deletedRecords)$/;

let committed;
let committedText;
let archived;

/** Every string `id` of 8 or more characters on an archived activity or governance record. */
function archivedRecordIds(doc) {
  const ids = new Set();
  for (const [key, list] of Object.entries(doc)) {
    if (!Array.isArray(list) || key === 'rubrics') continue;
    for (const record of list) {
      if (record && typeof record.id === 'string' && record.id.length >= 8) ids.add(record.id);
    }
  }
  return [...ids].sort();
}

function archivedUserNumericIds(doc) {
  return doc.users.map((u) => u.id).filter((id) => typeof id === 'number');
}

function archivedMrns(doc) {
  return [...new Set(doc.evaluations.map((e) => e.mrn).filter((m) => typeof m === 'string' && m.length >= 6))];
}

function archivedCareNavigatorNames(doc) {
  return doc.careNavigators.map((c) => c.name);
}

beforeAll(async () => {
  committedText = await readFile(COMMITTED_PATH, 'utf8');
  committed = JSON.parse(committedText);
  archived = await readJson(existsSync(ARCHIVE_PATH) ? ARCHIVE_PATH : REAL_SOURCES.dataPath);
});

describe('the committed scripts/seed/haven-config.json', () => {
  // @spec DATA-EXTRACT-013
  it('holds no evaluation, patient or Care Navigator key anywhere', () => {
    const activityKeys = walkJson(committed)
      .filter(([, key]) => ACTIVITY_KEY_RE.test(key))
      .map(([at]) => at);
    expect(activityKeys).toEqual([]);
  });

  // @spec DATA-EXTRACT-013
  it('holds no archived evaluation ID, MRN or Care Navigator name', () => {
    expect(archived.evaluations.length).toBeGreaterThan(0);
    for (const evaluation of archived.evaluations) expect(committedText).not.toContain(`"${evaluation.id}"`);
    for (const mrn of archivedMrns(archived)) expect(committedText).not.toContain(mrn);
    for (const name of archivedCareNavigatorNames(archived)) expect(committedText).not.toContain(name);
    expect(committedText).not.toMatch(/"EV-\d+"/);
  });

  // @spec DATA-EXTRACT-013
  it('holds no V1.103 record ID: no SLA-HAVEN, no BREACH- IDs, no numeric IDs', () => {
    expect(committedText).not.toContain('SLA-HAVEN');
    expect(committedText).not.toContain('BREACH-');
    for (const id of archivedRecordIds(archived)) expect(committedText).not.toContain(`"${id}"`);
    // Small V1.103 user IDs (1 to 6) collide with weights and working days, so
    // the text check covers the long ones; the walk below covers every id key.
    for (const id of archivedUserNumericIds(archived).filter((n) => n >= 1000)) {
      expect(committedText).not.toContain(String(id));
    }
    const numericIds = walkJson(committed).filter(([, key, value]) => /^(?:id|.*Id)$/.test(key) && typeof value === 'number');
    expect(numericIds).toEqual([]);
  });

  // @spec DATA-EXTRACT-009
  it('keeps Haven\'s nine reviewed breach categories with Other mandatory, the "Test" artifact removed', () => {
    const categories = breachCategoriesOf(committed);
    const labels = categories.map((c) => c.label);
    expect(labels).not.toContain('Test');
    expect([...labels].sort()).toEqual(
      [
        'Workload / Queue Volume',
        'Staffing / Coverage',
        'Reassignment Delay',
        'Missing Information',
        'Technical / System Issue',
        'Encounter or Recording Access Issue',
        'Awaiting Internal Clarification',
        'Process Error',
        'Other',
      ].sort(),
    );
    expect(categories.filter(isMandatoryReason).map((c) => c.label)).toEqual(['Other']);
  });

  // @spec DATA-ARCHIVE-005
  it('carries the six test accounts and no other archived user', () => {
    expect(usersOf(committed).map((u) => u.email).sort()).toEqual(
      [
        'admin@test.local',
        'director@test.local',
        'operations@test.local',
        'opslead@test.local',
        'qalead@test.local',
        'qas@test.local',
      ].sort(),
    );
    expect(committedText).not.toContain('zero@test.local');
  });
});

describe('seeded account names', () => {
  // @spec DATA-EXTRACT-016
  it('names each account from the made-up staff roster, with distinct first letters and initials and no archived name', async () => {
    const roster = {
      'admin@test.local': 'Grant Tollefson',
      'qas@test.local': 'Leah Brannigan',
      'qalead@test.local': 'Renee Castellano',
      'operations@test.local': 'Tasha Whitcomb',
      'opslead@test.local': 'Owen Hartsell',
      'director@test.local': 'Joanna Kesterson',
    };
    const users = usersOf(committed);
    expect(Object.fromEntries(users.map((u) => [u.email, u.name]))).toEqual(roster);
    const names = Object.values(roster);
    const initials = names.map((n) => n.split(' ').map((w) => w[0]).join(''));
    expect(new Set(names.map((n) => n[0])).size).toBe(names.length);
    expect(new Set(initials).size).toBe(names.length);
    for (const name of names) expect(name).not.toMatch(/^Test /);
    const sources = ['server/archive/data-v1.103.json', 'server/archive/test-users-v1.103.json', 'docs/reference/application-blueprint.md', 'docs/reference/planned-updates-v1201.md', 'docs/reference/product-overview-hld-lld.md'];
    // docs/reference is local only; the archive files are always present.
    const present = sources.filter((f) => existsSync(path.join(REPO_ROOT, f)));
    const archiveText = (await Promise.all(present.map((f) => readFile(path.join(REPO_ROOT, f), 'utf8')))).join('\n');
    for (const word of names.flatMap((n) => n.split(' '))) expect(archiveText, word).not.toContain(word);
  });
});

describe('the seed scripts reach V1.103 data only through haven-config.json', () => {
  const V1103_PATH_RE =
    /test-users|['"`]archive['"`]|archive[\\/]|data-v1\.103|server[\\/]data\.json|['"`]server['"`]\s*,\s*['"`]data\.json['"`]/;

  // @spec DATA-ARCHIVE-005
  it('has no seed script other than extract.mjs that names the V1.103 store, its test accounts or the archive', async () => {
    const files = await sourceFilesUnder('scripts/seed');
    expect(files).toContain('scripts/seed/generate.mjs');
    expect(files).toContain('scripts/seed/extract.mjs');
    const offenders = [];
    for (const rel of files) {
      if (rel === 'scripts/seed/extract.mjs') continue;
      // RPT's `archive` action (reporting design, Lifecycle) is named in plan steps as `name: 'archive'`; it is no path.
      const code = stripComments(await readFile(path.join(REPO_ROOT, rel), 'utf8')).replace(/\bname:\s*['"`]archive['"`]/g, '');
      if (V1103_PATH_RE.test(code)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });
});

describe('a master-only seed of the committed configuration', () => {
  let seeded;

  beforeAll(async () => {
    const master = await masterSeed();
    seeded = { store: master.document, text: master.text };
  }, SEED_HOOK_TIMEOUT_MS);

  // @spec DATA-EXTRACT-014
  it('gives every rubric a RUB-<ULID> ID', () => {
    const rubrics = seeded.store.rubrics;
    expect(rubrics.map((r) => r.code)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10']);
    for (const rubric of rubrics) expect(rubric.id).toMatch(RUBRIC_ID_RE);
    expect(new Set(rubrics.map((r) => r.id)).size).toBe(10);
  });

  // @spec DATA-ARCHIVE-005
  it('holds zero evaluations', () => {
    const evaluations = seeded.store.evaluations;
    expect(evaluations).toEqual([]);
  });

  // @spec DATA-ARCHIVE-005
  it('holds no V1.103 record ID: no SLA-HAVEN, no BREACH-HAVEN- IDs, no archived activity IDs', () => {
    expect(seeded.text).not.toContain('SLA-HAVEN');
    expect(seeded.text).not.toContain('BREACH-HAVEN-');
    expect(seeded.text).not.toContain('BREACH-ARC-');
    for (const id of archivedRecordIds(archived)) expect(seeded.text).not.toContain(`"${id}"`);
  });

  // @spec DATA-ARCHIVE-005
  it('gives every user a USR-<ULID> ID and keeps no numeric V1.103 user ID', () => {
    const users = seeded.store.users;
    expect(users).toHaveLength(6);
    for (const user of users) expect(user.id).toMatch(USER_ID_RE);
    const numericIds = walkJson(seeded.store).filter(([, key, value]) => /^(?:id|.*Id)$/.test(key) && typeof value === 'number');
    expect(numericIds).toEqual([]);
    for (const id of archivedUserNumericIds(archived)) {
      expect(seeded.text).not.toMatch(new RegExp(`"(?:id|[A-Za-z]*Id)"\\s*:\\s*"?${id}"?[,}\\s]`));
    }
  });

  // @spec DATA-ARCHIVE-005
  it('holds no archived Care Navigator, MRN or patient data', () => {
    const careNavigators = seeded.store.careNavigators;
    for (const name of archivedCareNavigatorNames(archived)) {
      expect(careNavigators.some((c) => c.name === name)).toBe(false);
      expect(seeded.text).not.toContain(name);
    }
    for (const mrn of archivedMrns(archived)) expect(seeded.text).not.toContain(mrn);
    expect(seeded.store).not.toHaveProperty('patients');
  });
});

describe('a full seed of the committed configuration', () => {
  let seeded;

  beforeAll(async () => {
    const full = await fullSeed();
    seeded = { store: full.document, text: full.text };
  }, SEED_HOOK_TIMEOUT_MS);

  // The seeded evaluations reuse the EV-<n> numbering, so archived IDs may name
  // seeded records; none carries an archived record's content.
  // @spec DATA-ARCHIVE-005
  it('holds evaluations, MRNs, Care Navigators and source references, none of them archived', () => {
    const store = seeded.store;
    expect(store.evaluations.length).toBeGreaterThan(100);
    expect(store.careNavigators.length).toBeGreaterThan(0);

    // One archived MRN field holds an evaluation ID (EV-1044), which the seeded
    // numbering reuses as an ID; every MRN is checked on the MRN fields, the
    // others also against the whole text.
    const archivedMrnSet = new Set(archivedMrns(archived));
    for (const mrn of archivedMrnSet) if (!/^EV-\d+$/.test(mrn)) expect(seeded.text, mrn).not.toContain(mrn);
    const seededMrns = store.evaluations.flatMap((e) => [e.content?.mrn, ...(e.versions ?? []).map((v) => v.content?.mrn)]).filter(Boolean);
    expect(seededMrns.length).toBeGreaterThan(100);
    expect(seededMrns.filter((mrn) => archivedMrnSet.has(mrn))).toEqual([]);
    for (const name of archivedCareNavigatorNames(archived)) {
      expect(seeded.text, name).not.toContain(name);
      expect(store.careNavigators.some((c) => c.name === name)).toBe(false);
    }
    const references = [...new Set(archived.evaluations.map((e) => e.sourceReference).filter((r) => typeof r === 'string' && r.length >= 6))];
    expect(references.length).toBeGreaterThan(0);
    for (const reference of references) if (!/^EV-\d+$/.test(reference)) expect(seeded.text, reference).not.toContain(reference);
    const seededReferences = walkJson(store).filter(([, key]) => key === 'sourceReference').map(([, , value]) => value);
    expect(seededReferences.filter((value) => references.includes(value))).toEqual([]);
    expect(seeded.text).not.toContain('SLA-HAVEN');
    expect(seeded.text).not.toContain('BREACH-HAVEN-');

    expect(store).not.toHaveProperty('patients');
    const numericIds = walkJson(store).filter(([, key, value]) => /^(?:id|.*Id)$/.test(key) && typeof value === 'number');
    expect(numericIds).toEqual([]);
  });
});
