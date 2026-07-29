// @vitest-environment node
//
// API tests for the program scope and trimming of GET /api/bootstrap
// (sub-slice 2h, area A8), and for the user directory kept current through
// live `change` refs on `users`.
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-design.md: Endpoint Catalogue
//     (Bootstrap row: reference data in the caller's scope, the directory
//     with `programCodes` trimmed to the programs shared with the caller),
//     Shared conventions (Live update events: a subscriber receives a ref
//     `{ collection, id, version, op }` when canSee admits the record);
//   - the identity-access design: Visibility by collection (programs,
//     calendars, breach categories and Care Navigators by program scope,
//     flags whose programCodes intersect the caller's, multi-program records
//     trimmed to the intersection), "Bootstrap and reference data: built from
//     the same canSee and trimming rules", User Directory (every signed-in
//     user receives the whole directory, kept current by change refs on
//     users), SLA read trimming for QAS and Operational Personnel;
//   - the master-data design: Care Navigator and flag visibility, Reads;
//   - the SLA design: Read Access (every role reads its programs' calendar
//     and active breach categories; leads also read inactive ones);
//   - docs/research/slice2-decisions-2b-2c.md E5 (canSee returns false for
//     breachCategories with active false when the role is qas or
//     ops_personnel, so routes, live refs and bootstrap agree).
//
// Setup, through the real APIs as the seeded Administrator on a copy of the
// master-only seed: program OTHER (rubric L1 weighted 100, one encounter
// type; its create runs SLA's initializeProgramSla, giving OTHER a calendar
// and the default breach categories) created and activated; a Care
// Navigator in OTHER only and one in HAVEN and OTHER; a flag offered on
// OTHER only; and, while the seeded QA Lead's GET /api/events stream is
// open, a new QAS user in HAVEN and OTHER through POST /api/users.
//
// Test data only: every name and email below is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { activateProgram, createCareNavigator, createFlag, createProgram } from '../../helpers/server/mdata-store-setup.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { startSeededAppServer } from '../../helpers/server/seeded-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const EVENT_WAIT_MS = 5000;

const OTHER_PROGRAM = Object.freeze({
  programCode: 'OTHER',
  name: 'Other Program',
  rubrics: Object.freeze([Object.freeze({ rubricCode: 'L1', weight: 100 })]),
  encounterTypes: Object.freeze([Object.freeze({ label: 'Other intake' })]),
});

const NEW_USER = Object.freeze({
  name: 'Test Bootstrap Coach',
  email: 'bootstrap.coach@test.local',
  role: 'qas',
  programCodes: Object.freeze(['HAVEN', 'OTHER']),
});

let server;
let admin;
let qas;
let qaLead;
let qaLeadStream;
let cnOther;
let cnBoth;
let flagOther;
let newUser;
/** GET /api/bootstrap data after the setup, keyed by role key. */
const after = {};

beforeAll(async () => {
  server = await startSeededAppServer();
  admin = await server.signInAs('administrator');
  qas = await server.signInAs('qas');
  qaLead = await server.signInAs('qa_lead');

  qaLeadStream = await server.openEvents(qaLead);
  if (qaLeadStream.response.status !== 200) {
    throw new Error(`The QA Lead's event stream answered ${qaLeadStream.response.status}.`);
  }

  const created = await createProgram(admin.client, {
    ...OTHER_PROGRAM,
    rubrics: OTHER_PROGRAM.rubrics.map((r) => ({ ...r })),
    encounterTypes: OTHER_PROGRAM.encounterTypes.map((t) => ({ ...t })),
  });
  await activateProgram(admin.client, 'OTHER', created.version);
  cnOther = await createCareNavigator(admin.client, { name: 'Morgan Otherline', programCodes: ['OTHER'] });
  cnBoth = await createCareNavigator(admin.client, { name: 'Riley Twoline', programCodes: ['HAVEN', 'OTHER'] });
  flagOther = await createFlag(admin.client, {
    code: 'RF-21',
    kind: 'red_flag',
    name: 'Other program flag',
    description: 'Test flag RF-21, offered on OTHER only.',
    severity: 'medium',
    programCodes: ['OTHER'],
  });

  const userRes = await admin.client.create('users', { ...NEW_USER, programCodes: [...NEW_USER.programCodes] });
  if (userRes.status !== 201) throw new Error(`Creating the user answered ${userRes.status}: ${userRes.text}`);
  newUser = userRes.body.data;

  for (const [roleKey, session] of [['administrator', admin], ['qas', qas], ['qa_lead', qaLead]]) {
    const res = await server.bootstrap(session);
    if (res.status !== 200) throw new Error(`Bootstrap as ${roleKey} answered ${res.status}: ${res.text}`);
    after[roleKey] = res.body.data;
  }
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  qaLeadStream?.close();
  await closeAllTestServers();
});

function idsOf(list) {
  return list.map((record) => record.id).sort();
}

function entryById(list, id) {
  return list.find((record) => record.id === id);
}

function storedHavenCategories() {
  return server.records('breachCategories').filter((c) => c.programCode === 'HAVEN');
}

function storedCalendarId(programCode) {
  const calendar = server.records('programCalendars').find((c) => c.programCode === programCode);
  if (!calendar) throw new Error(`No calendar for ${programCode} in the store.`);
  return calendar.id;
}

describe('setup through the real master-data API', () => {
  // @spec IAM-APPLY-011
  it('gave OTHER a calendar and default breach categories in the store', () => {
    expect(server.records('programs').map((p) => p.id).sort()).toEqual(['HAVEN', 'OTHER']);
    expect(storedCalendarId('OTHER')).toMatch(/^CAL-/);
    expect(server.records('breachCategories').filter((c) => c.programCode === 'OTHER').length).toBeGreaterThan(0);
  });
});

describe('the Administrator bootstrap covers every program', () => {
  // @spec IAM-APPLY-011, MDATA-READ-027, SLA-READ-001
  it('includes OTHER, its calendar and categories, both new Care Navigators and the OTHER flag', () => {
    const data = after.administrator;
    expect(data.programs.map((p) => p.id).sort()).toEqual(['HAVEN', 'OTHER']);
    expect(idsOf(data.programCalendars)).toEqual([storedCalendarId('HAVEN'), storedCalendarId('OTHER')].sort());
    expect(idsOf(data.breachCategories)).toEqual(idsOf(server.records('breachCategories')));
    expect(entryById(data.careNavigators, cnOther.id)).toMatchObject({ id: cnOther.id, programCodes: ['OTHER'] });
    expect(entryById(data.careNavigators, cnBoth.id)).toMatchObject({ id: cnBoth.id, programCodes: ['HAVEN', 'OTHER'] });
    expect(entryById(data.flags, flagOther.id)).toMatchObject({ code: 'RF-21', programCodes: ['OTHER'] });
    expect(data.flags.map((f) => f.code).sort()).toEqual(['CF-03', 'RF-04', 'RF-07', 'RF-21']);
  });

  // @spec IAM-APPLY-011, DATA-ROUTE-002
  it('gives every program code of each directory entry, and [] for the Administrator', () => {
    const data = after.administrator;
    expect(entryById(data.users, admin.user.id).programCodes).toEqual([]);
    expect(entryById(data.users, qas.user.id).programCodes).toEqual(['HAVEN']);
    expect(entryById(data.users, newUser.id).programCodes).toEqual(['HAVEN', 'OTHER']);
  });
});

describe('the QAS bootstrap covers HAVEN only', () => {
  // @spec IAM-APPLY-011, MDATA-READ-027
  it('excludes OTHER, the Care Navigator in OTHER only and the flag offered on OTHER only', () => {
    const data = after.qas;
    expect(data.programs.map((p) => p.id)).toEqual(['HAVEN']);
    expect(entryById(data.careNavigators, cnOther.id)).toBeUndefined();
    expect(entryById(data.flags, flagOther.id)).toBeUndefined();
    expect(data.flags.map((f) => f.code).sort()).toEqual(['CF-03', 'RF-04', 'RF-07']);
  });

  // @spec IAM-APPLY-011
  it('trims the programCodes of the Care Navigator in HAVEN and OTHER to HAVEN', () => {
    expect(entryById(after.qas.careNavigators, cnBoth.id)).toMatchObject({ id: cnBoth.id, programCodes: ['HAVEN'] });
  });

  // @spec SLA-READ-001, IAM-APPLY-011
  it('carries the HAVEN calendar only and the 9 active HAVEN breach categories only', () => {
    const data = after.qas;
    expect(idsOf(data.programCalendars)).toEqual([storedCalendarId('HAVEN')]);
    const activeHaven = storedHavenCategories().filter((c) => c.active === true);
    expect(activeHaven).toHaveLength(9);
    expect(data.breachCategories).toHaveLength(9);
    expect(idsOf(data.breachCategories)).toEqual(idsOf(activeHaven));
    for (const category of data.breachCategories) {
      expect(category).toMatchObject({ programCode: 'HAVEN', active: true });
      expect(category).toMatchObject({ id: expect.any(String), label: expect.any(String), order: expect.any(Number), kind: expect.any(String) });
    }
  });

  // @spec IAM-APPLY-011, DATA-ROUTE-002
  it('trims directory programCodes to HAVEN, gives [] for the Administrator and matches GET /api/users', async () => {
    const data = after.qas;
    expect(entryById(data.users, admin.user.id).programCodes).toEqual([]);
    expect(entryById(data.users, qaLead.user.id).programCodes).toEqual(['HAVEN']);
    expect(entryById(data.users, newUser.id).programCodes).toEqual(['HAVEN']);
    const read = await qas.client.get('/api/users');
    expect(read.status, read.text).toBe(200);
    const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    expect([...data.users].sort(byId)).toEqual([...read.body.data].sort(byId));
  });
});

describe('the QA Lead bootstrap covers HAVEN with its inactive breach categories', () => {
  // @spec SLA-READ-001, IAM-APPLY-011
  it('carries all 12 HAVEN breach categories, including the 3 inactive defaults, and none of OTHER', () => {
    const data = after.qa_lead;
    expect(data.programs.map((p) => p.id)).toEqual(['HAVEN']);
    expect(idsOf(data.programCalendars)).toEqual([storedCalendarId('HAVEN')]);
    expect(data.breachCategories).toHaveLength(12);
    expect(idsOf(data.breachCategories)).toEqual(idsOf(storedHavenCategories()));
    const inactive = data.breachCategories.filter((c) => c.active === false).map((c) => c.label).sort();
    expect(inactive).toEqual(['Awaiting information', 'System issue', 'Workload']);
    expect(entryById(data.careNavigators, cnOther.id)).toBeUndefined();
    expect(entryById(data.flags, flagOther.id)).toBeUndefined();
  });
});

describe('the user directory stays current through change refs on users', () => {
  // @spec IAM-DIR-004
  it('sends the QA Lead stream a created ref for the user the Administrator created, and the next bootstrap lists the user', async () => {
    const event = await qaLeadStream.waitFor(
      (e) => e.event === 'change' && Array.isArray(e.data?.changes) && e.data.changes.some((c) => c.collection === 'users' && c.id === newUser.id),
      EVENT_WAIT_MS,
    );
    const ref = event.data.changes.find((c) => c.collection === 'users' && c.id === newUser.id);
    expect(ref).toEqual({ collection: 'users', id: newUser.id, version: 1, op: 'created' });
    expect(entryById(after.qa_lead.users, newUser.id)).toEqual({
      id: newUser.id,
      name: 'Test Bootstrap Coach',
      role: 'qas',
      status: 'active',
      programCodes: ['HAVEN'],
    });
  });
});
