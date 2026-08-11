// @vitest-environment node
//
// API tests for GET /api/bootstrap on the default master-only seed (sub-slice
// 2h, area A8): what the bootstrap carries, its session checks, and what it
// never carries.
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-design.md: Endpoint Catalogue
//     (Bootstrap row), Shared conventions (Error envelope: 401
//     UNAUTHENTICATED with details.reason; fields at header.<Name>), Module
//     Map (`server/routes/bootstrap.js`, sub-slice 2h), Store Model
//     (`repo.storeOrigin()` from `meta.origin`), Decisions (Seeded-data
//     label: `storeOrigin` is `{ kind, anchorIso }`), Starting Data: Archive
//     and Seed (the six test accounts, rubrics L1 to L10, flags RF-04, RF-07
//     and CF-03, about ten Care Navigators, organization settings);
//   - the identity-access design: User Directory (`{ id, name, role,
//     status }` plus `programCodes` trimmed to the shared programs, email and
//     sign-in data never in the directory), Visibility (slaOwnerEpisodes
//     admitted to no actor), Client behavior (GET /api/auth/me
//     `{ data: { user, session } }`);
//   - the master-data design: Program (encounterTypes `[{ id, label,
//     status }]`), Return reason list (the seven defaults), Reads (bootstrap
//     carries the same master data as the endpoints);
//   - the SLA design: Read Access (every role reads the program calendar and
//     active breach categories; the bootstrap carries them; inactive ones to
//     Administrators and leads), Missing-owner episodes (server-internal, not
//     in the bootstrap);
//   - docs/research/slice2-decisions-2b-2c.md E5 (canSee trims inactive
//     breach categories and every programSlaConfigs record for QAS and
//     Operational Personnel).
//
// The success body is `{ data, meta: { storeEpoch, storeRev } }`, with the
// keys `user`, `programs`, `rubrics`, `flags`, `careNavigators`, `users`,
// `settings`, `programCalendars`, `breachCategories`, `appVersion`,
// `schemaVersion`, `storeEpoch`, `storeRev` and `storeOrigin` in `data`.
// Snippets join the bootstrap in build slice 4 and are not asserted here.
//
// The master-only seed holds HAVEN with 12 breach categories: the 9 active
// reviewed ones (Other included) and the 3 deactivated standard defaults
// Workload, Awaiting information and System issue.
//
// Test data only: the seeded store and its accounts are synthetic.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CARE_NAVIGATOR_COUNT } from '../../../scripts/seed/plan.js';
import { CURRENT_SCHEMA_VERSION } from '../../../server/repo/migrations/index.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { startIamServer } from '../../helpers/server/iam-test-server.js';
import { encounterTypeLabels, organizationOf, readJson } from '../../helpers/server/seed-archive-fixtures.js';
import { HAVEN_CONFIG_PATH, REPO_ROOT, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { SEEDED_ROLE_KEYS, SEEDED_SERVER_START_ISO, startSeededAppServer } from '../../helpers/server/seeded-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const EXPECTED_USER_FIELD = 'header.X-Groundline-Expected-User';

/** Keys every bootstrap `data` object carries in slice 2. */
const REQUIRED_KEYS = Object.freeze([
  'appVersion',
  'breachCategories',
  'careNavigators',
  'flags',
  'programCalendars',
  'programs',
  'rubrics',
  'schemaVersion',
  'settings',
  'storeEpoch',
  'storeOrigin',
  'storeRev',
  'user',
  'users',
]);

/** Keys no bootstrap ever carries, for any role. */
const FORBIDDEN_KEYS = Object.freeze(['slaOwnerEpisodes', 'programSlaConfigs', 'credentials', 'notifications']);

/** The directory entry fields (DATA-ROUTE-002). */
const DIRECTORY_KEYS = Object.freeze(['id', 'name', 'programCodes', 'role', 'status']);

/** MDATA's default return reason list (MDATA-RTN-002), in order. */
const DEFAULT_RETURN_REASONS = Object.freeze([
  Object.freeze({ code: 'rating_too_high', label: 'Rating too high' }),
  Object.freeze({ code: 'rating_too_low', label: 'Rating too low' }),
  Object.freeze({ code: 'evidence_missing', label: 'Evidence missing' }),
  Object.freeze({ code: 'flag_wrong_or_missing', label: 'Wrong or missing flag' }),
  Object.freeze({ code: 'na_misapplied', label: 'N/A misapplied' }),
  Object.freeze({ code: 'rubric_ambiguous', label: 'Rubric ambiguous' }),
  Object.freeze({ code: 'encounter_details_wrong', label: 'Encounter details wrong' }),
]);

const RUBRIC_CODES = Object.freeze(['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10']);

const BCRYPT_RE = /\$2[aby]\$\d{2}\$/;

let server;
let config;
let appVersion;
/** Signed-in sessions keyed by role key. */
const sessions = {};
/** GET /api/bootstrap responses keyed by role key. */
const bootstraps = {};

beforeAll(async () => {
  config = await readJson(HAVEN_CONFIG_PATH);
  appVersion = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8')).version;
  server = await startSeededAppServer();
  for (const roleKey of SEEDED_ROLE_KEYS) {
    sessions[roleKey] = await server.signInAs(roleKey);
    bootstraps[roleKey] = await server.bootstrap(sessions[roleKey]);
  }
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

function dataOf(roleKey) {
  const res = bootstraps[roleKey];
  expect(res.status, `${roleKey}: ${res.text}`).toBe(200);
  return res.body.data;
}

function byNumericCode(a, b) {
  return Number(a.slice(1)) - Number(b.slice(1));
}

function idsOf(list) {
  return list.map((record) => record.id).sort();
}

/** Every string value in a JSON value, depth first. */
function stringsIn(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => stringsIn(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => stringsIn(item, out));
  return out;
}

describe('GET /api/bootstrap session checks', () => {
  // @spec DATA-ROUTE-001
  it('answers 401 UNAUTHENTICATED with reason missing when the request carries no session', async () => {
    const admin = sessions.administrator;
    const res = await server.anonymous({ expectedUserId: admin.user.id }).get('/api/bootstrap');
    expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'missing' } });
  });

  // @spec DATA-ROUTE-001
  it('answers 422 VALIDATION_FAILED at header.X-Groundline-Expected-User when a signed-in request omits that header', async () => {
    const res = await sessions.administrator.client.expecting(null).get('/api/bootstrap');
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: [EXPECTED_USER_FIELD] });
  });
});

describe('GET /api/bootstrap for the Administrator on the master-only seed', () => {
  // @spec DATA-ROUTE-001
  it('answers 200 with data holding every slice-2 bootstrap key and meta holding storeEpoch and storeRev', () => {
    const res = bootstraps.administrator;
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['data', 'meta']);
    expect(Object.keys(res.body.data)).toEqual(expect.arrayContaining([...REQUIRED_KEYS]));
    expect(res.body.meta).toMatchObject({ storeEpoch: expect.any(String), storeRev: expect.any(Number) });
  });

  // Data-platform design, Endpoint Catalogue, Bootstrap row: meta.atIso is the server clock's instant at response time.
  // @spec DATA-ROUTE-008
  it('carries meta.atIso, the server clock instant at response time', () => {
    // The seeded server runs on a manual clock held at its start instant.
    expect(bootstraps.administrator.body.meta.atIso).toBe(SEEDED_SERVER_START_ISO);
    expect(bootstraps.qas.body.meta.atIso).toBe(SEEDED_SERVER_START_ISO);
  });

  // @spec DATA-ROUTE-008
  it('carries the instant of each response: a later read after the clock moved carries the later instant', async () => {
    const laterIso = new Date(Date.parse(SEEDED_SERVER_START_ISO) + 60_000).toISOString();
    server.clock.set(laterIso);
    try {
      const res = await server.bootstrap(sessions.administrator);
      expect(res.status).toBe(200);
      expect(res.body.meta.atIso).toBe(laterIso);
    } finally {
      server.clock.set(SEEDED_SERVER_START_ISO);
    }
  });

  // @spec DATA-ROUTE-001
  it('carries the caller profile equal to data.user of GET /api/auth/me', async () => {
    const admin = sessions.administrator;
    const me = await admin.client.get('/api/auth/me');
    expect(me.status).toBe(200);
    const data = dataOf('administrator');
    expect(data.user).toEqual(me.body.data.user);
    expect(data.user.id).toBe(admin.user.id);
    expect(data.user.role).toBe('administrator');
  });

  // @spec DATA-ROUTE-001, MDATA-READ-027
  it('carries HAVEN only, with the reviewed encounter type list and the seven default return reasons', () => {
    const data = dataOf('administrator');
    expect(data.programs.map((p) => p.id)).toEqual(['HAVEN']);
    const [haven] = data.programs;
    expect(haven.status).toBe('active');
    const expectedLabels = encounterTypeLabels(config);
    expect(expectedLabels.length).toBeGreaterThan(0);
    expect(haven.encounterTypes.map((t) => t.label)).toEqual(expectedLabels);
    for (const type of haven.encounterTypes) expect(type.status).toBe('active');
    expect(haven.returnReasons.map(({ code, label }) => ({ code, label }))).toEqual(DEFAULT_RETURN_REASONS.map((r) => ({ ...r })));
    for (const reason of haven.returnReasons) expect(reason.status).toBe('active');
  });

  // @spec DATA-ROUTE-001, MDATA-READ-027
  it('carries the rubric library L1 to L10, the flags RF-04, RF-07 and CF-03, and every seeded Care Navigator', () => {
    const data = dataOf('administrator');
    expect(data.rubrics.map((r) => r.code).sort(byNumericCode)).toEqual([...RUBRIC_CODES]);
    expect(data.flags.map((f) => f.code).sort()).toEqual(['CF-03', 'RF-04', 'RF-07']);
    const flagsByCode = Object.fromEntries(data.flags.map((f) => [f.code, f]));
    expect(flagsByCode['CF-03']).toMatchObject({ kind: 'critical_failure', severity: 'critical', programCodes: ['HAVEN'] });
    expect(flagsByCode['RF-04']).toMatchObject({ kind: 'red_flag', severity: 'medium', programCodes: ['HAVEN'] });
    expect(flagsByCode['RF-07']).toMatchObject({ kind: 'red_flag', severity: 'medium', programCodes: ['HAVEN'] });
    expect(data.careNavigators).toHaveLength(CARE_NAVIGATOR_COUNT);
    expect(idsOf(data.careNavigators)).toEqual(idsOf(server.records('careNavigators')));
    for (const cn of data.careNavigators) expect(cn.programCodes).toEqual(['HAVEN']);
  });

  // @spec DATA-ROUTE-001, MDATA-READ-027
  it('carries settings.organization equal to the reviewed organization settings in haven-config.json', () => {
    const expected = organizationOf(config);
    expect(expected).toBeTruthy();
    expect(dataOf('administrator').settings.organization).toEqual(expected);
  });

  // @spec DATA-ROUTE-001, DATA-ROUTE-002, IAM-DIR-004
  it('carries the user directory of the six seeded accounts with only id, name, role, status and programCodes', () => {
    const data = dataOf('administrator');
    expect(data.users).toHaveLength(6);
    expect(idsOf(data.users)).toEqual(idsOf(server.records('users')));
    for (const entry of data.users) {
      expect(Object.keys(entry).sort()).toEqual([...DIRECTORY_KEYS]);
      expect(entry).not.toHaveProperty('email');
      expect(entry.status).toBe('active');
    }
    const byRole = Object.fromEntries(data.users.map((entry) => [entry.role, entry]));
    expect(Object.keys(byRole).sort()).toEqual([...SEEDED_ROLE_KEYS].sort());
    expect(byRole.administrator.programCodes).toEqual([]);
    for (const roleKey of SEEDED_ROLE_KEYS.filter((key) => key !== 'administrator')) {
      expect(byRole[roleKey].programCodes).toEqual(['HAVEN']);
    }
    const stored = Object.fromEntries(server.records('users').map((u) => [u.id, u]));
    for (const entry of data.users) expect(entry.name).toBe(stored[entry.id].name);
  });

  // @spec DATA-ROUTE-001, SLA-READ-001
  it('carries the HAVEN calendar and all 12 HAVEN breach categories, the 3 deactivated defaults included', () => {
    const data = dataOf('administrator');
    const storedCalendar = server.records('programCalendars').find((c) => c.programCode === 'HAVEN');
    expect(storedCalendar).toBeTruthy();
    expect(data.programCalendars.map((c) => c.id)).toEqual([storedCalendar.id]);
    expect(data.programCalendars[0]).toMatchObject({ programCode: 'HAVEN', timezone: 'America/New_York' });

    expect(data.breachCategories).toHaveLength(12);
    expect(idsOf(data.breachCategories)).toEqual(idsOf(server.records('breachCategories')));
    expect(data.breachCategories.filter((c) => c.active === true)).toHaveLength(9);
    const inactive = data.breachCategories.filter((c) => c.active === false).map((c) => c.label).sort();
    expect(inactive).toEqual(['Awaiting information', 'System issue', 'Workload']);
    for (const category of data.breachCategories) {
      expect(category).toMatchObject({ id: expect.any(String), label: expect.any(String), order: expect.any(Number), kind: expect.any(String) });
    }
  });

  // Every role reads the calendar and the active categories; Operational Personnel get only the active ones.
  // @spec SLA-READ-001
  it('carries the HAVEN calendar and every active HAVEN breach category with id, label, order and kind, for every role', () => {
    const storedCalendar = server.records('programCalendars').find((c) => c.programCode === 'HAVEN');
    const active = server.records('breachCategories').filter((c) => c.programCode === 'HAVEN' && c.active === true && !c.deleted);
    expect(active).toHaveLength(9);
    for (const roleKey of SEEDED_ROLE_KEYS) {
      const data = dataOf(roleKey);
      expect(data.programCalendars.map((c) => c.id), roleKey).toEqual([storedCalendar.id]);
      const byId = new Map(data.breachCategories.map((c) => [c.id, c]));
      for (const category of active) {
        expect(byId.get(category.id), `${roleKey} misses ${category.label}`).toMatchObject({
          id: category.id,
          label: category.label,
          order: category.order,
          kind: category.kind,
        });
      }
    }
    expect(idsOf(dataOf('ops_personnel').breachCategories)).toEqual(idsOf(active));
  });

  // @spec DATA-ROUTE-001, DATA-ROUTE-005
  it('carries appVersion from package.json, the current schemaVersion, the response meta storeEpoch and storeRev, and the seed storeOrigin', () => {
    const res = bootstraps.administrator;
    const data = dataOf('administrator');
    expect(data.appVersion).toBe(appVersion);
    expect(data.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(data.schemaVersion).toBe(server.seed.document.schemaVersion);
    expect(data.storeEpoch).toBe(res.body.meta.storeEpoch);
    expect(data.storeRev).toBe(res.body.meta.storeRev);
    expect(data.storeEpoch).toBe(server.seed.document.meta.storeEpoch);
    expect(data.storeOrigin).toEqual({ kind: 'seed', anchorIso: '2026-10-08T16:00:00.000Z' });
  });
});

describe('GET /api/bootstrap never carries server-internal or secret data', () => {
  // @spec SLA-EPISODE-006, DATA-ROUTE-002
  it('has no slaOwnerEpisodes, programSlaConfigs, credentials or notifications key and no email or password hash, for every role', () => {
    for (const roleKey of SEEDED_ROLE_KEYS) {
      const res = bootstraps[roleKey];
      expect(res.status, `${roleKey}: ${res.text}`).toBe(200);
      const data = res.body.data;
      for (const key of FORBIDDEN_KEYS) expect(Object.keys(data), `${roleKey} carries ${key}`).not.toContain(key);
      const strings = stringsIn(data);
      expect(strings.filter((s) => /^SOE-/.test(s)), `${roleKey} carries an episode ID`).toEqual([]);
      expect(strings.filter((s) => BCRYPT_RE.test(s)), `${roleKey} carries a password hash`).toEqual([]);
      for (const entry of data.users) expect(Object.keys(entry).sort(), `${roleKey} directory entry`).toEqual([...DIRECTORY_KEYS]);
    }
  });
});

describe('GET /api/bootstrap on a store that was not seeded', () => {
  // @spec DATA-ROUTE-005
  it('answers storeOrigin null when the store has no meta.origin', async () => {
    const iamServer = await startIamServer();
    const res = await iamServer.client.get('/api/bootstrap');
    expect(res.status, res.text).toBe(200);
    expect(iamServer.repo.storeOrigin()).toBeNull();
    expect(res.body.data.storeOrigin).toBeNull();
    expect(res.body.data.storeEpoch).toBe(res.body.meta.storeEpoch);
    expect(res.body.data.storeRev).toBe(res.body.meta.storeRev);
    await iamServer.close();
  });
});
