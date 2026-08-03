// @vitest-environment node
//
// API tests for MDATA's write conventions and errors on the sub-slice 2c
// writes (master-data design: Write Actions and Errors; data-platform design:
// Endpoint style, Optimistic concurrency, Error envelope, Check order, Audit
// Event Store). The 2c writes are the creates of program, rubric, flag and
// Care Navigator, program `activate`, Care Navigator `deactivate` and
// `updateOrganization`.
//
// The server is the in-process Groundline server with the real IAM, MDATA and
// SLA components (tests/helpers/server/mdata-test-server.js), started once for
// the file with every account signed in once. Non-Administrator accounts are
// scoped to HAVEN, which the file creates first through the API as the
// Administrator (the baseline: rubric "Greeting", the Inactive program HAVEN
// and one Care Navigator); until then the stored users refer to a program
// that does not exist yet, which startup validation reports as a warning only
// (DATA-START-009). A test that creates or changes records uses names, codes
// and employee IDs of its own (`unique`), so no test depends on another, and
// counts and versions are compared with the values the test read first.
//
// Assumptions fixed by these tests where the designs leave a detail open:
//   - `details.key` of DUPLICATE_KEY names the natural-key field (`code`,
//     `name`, `employeeId`), as the platform tests with the fixture component
//     already assume;
//   - an Operational Personnel user cannot see a Care Navigator before any
//     evaluation was assigned to them (IAM's visibility rule), so their
//     `deactivate` stops at the visibility step with 404 NOT_FOUND (Check
//     order step 9) before the permission step;
//   - an action's audit `changes` list only the fields it changed, so a status
//     action carries exactly `[{ field: 'status', from, to }]`.
//
// Test data only: every name, code and employee ID is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN_ID = IAM_TEST_ACCOUNTS.admin.id;
const SETUP_MS = 60_000;

const SCOPED_ACCOUNTS = Object.freeze([
  IAM_TEST_ACCOUNTS.admin,
  IAM_TEST_ACCOUNTS.qas,
  IAM_TEST_ACCOUNTS.qaLead,
  IAM_TEST_ACCOUNTS.opsPersonnel,
  IAM_TEST_ACCOUNTS.opsLead,
  IAM_TEST_ACCOUNTS.director,
]);

const ORGANIZATION = Object.freeze({
  name: 'ACME',
  endorsementLine: 'CARE NETWORK · CALL QUALITY',
  supportContact: '',
  timezone: 'America/Chicago',
});

function programBody(rubricCode, overrides = {}) {
  return {
    programCode: 'HAVEN',
    name: 'Haven',
    timezone: 'America/New_York',
    rubrics: [{ rubricCode, weight: 100 }],
    encounterTypes: [{ label: 'Inbound call' }],
    ...overrides,
  };
}

function flagBody(overrides = {}) {
  return {
    code: 'RF-04',
    kind: 'red_flag',
    name: 'Missed callback',
    description: 'The navigator did not schedule the promised callback.',
    severity: 'high',
    programCodes: ['HAVEN'],
    ...overrides,
  };
}

function careNavigatorBody(overrides = {}) {
  return { name: 'Jordan Rivers', employeeId: 'EMP-1001', programCodes: ['HAVEN'], ...overrides };
}

let sequence = 0;
/** A value no other test in this file uses: `<prefix><n>`. */
function unique(prefix) {
  sequence += 1;
  return `${prefix}${sequence}`;
}

/** A program body with a code and name of its own. */
function newProgramBody(rubricCode, overrides = {}) {
  const programCode = unique('WC');
  return programBody(rubricCode, { programCode, name: `Program ${programCode}`, ...overrides });
}

async function created(res) {
  expectActionEnvelope(res, { status: 201 });
  return res.body.data;
}

/** As the Administrator: rubric "Greeting", the complete Inactive program HAVEN, and one Care Navigator. */
async function createBaseline(c) {
  const rubric = await created(await c.create('rubrics', { name: 'Greeting' }));
  const program = await created(await c.create('programs', programBody(rubric.code)));
  const careNavigator = await created(await c.create('careNavigators', careNavigatorBody()));
  return { rubric, program, careNavigator };
}

/** The seven 2c writes as { label, action, send(client) }, each with a body valid for its schema. */
function twoCWrites(careNavigatorId, sendOptions = {}) {
  return [
    { label: 'create program', action: 'programs.create', send: (c) => c.create('programs', { programCode: 'NEWP', name: 'New Program' }, sendOptions) },
    { label: 'create rubric', action: 'rubrics.create', send: (c) => c.create('rubrics', { name: 'Empathy' }, sendOptions) },
    { label: 'create flag', action: 'flags.create', send: (c) => c.create('flags', flagBody({ code: 'RF-09' }), sendOptions) },
    {
      label: 'create Care Navigator',
      action: 'careNavigators.create',
      send: (c) => c.create('careNavigators', { name: 'Casey Morgan', programCodes: ['HAVEN'] }, sendOptions),
    },
    { label: 'activate program', action: 'programs.activate', send: (c) => c.action('programs', 'HAVEN', 'activate', { baseVersion: 1 }, sendOptions) },
    {
      label: 'deactivate Care Navigator',
      action: 'careNavigators.deactivate',
      send: (c) => c.action('careNavigators', careNavigatorId, 'deactivate', { baseVersion: 1 }, sendOptions),
    },
    {
      label: 'update organization',
      action: 'settings.updateOrganization',
      send: (c) => c.action('settings', 'settings', 'updateOrganization', { baseVersion: 1, organization: { ...ORGANIZATION } }, sendOptions),
    },
  ];
}

let server;
let client;
let baseline;
const clients = {};

beforeAll(async () => {
  server = await startMasterDataServer({ accounts: SCOPED_ACCOUNTS });
  client = server.client;
  baseline = await createBaseline(client);
  for (const key of ['qas', 'qaLead', 'opsLead', 'director', 'opsPersonnel']) {
    clients[key] = (await server.signInAs(key)).client;
  }
}, SETUP_MS);

afterAll(async () => {
  await closeAllTestServers();
});

const settingsVersion = () => server.repo.get('settings', 'settings').version;

/** The parts of the store a refused 2c write must leave as they were. */
function guardedState() {
  return {
    haven: server.repo.get('programs', 'HAVEN'),
    careNavigator: server.repo.get('careNavigators', baseline.careNavigator.id),
    settings: server.repo.get('settings', 'settings'),
    rubrics: server.repo.list('rubrics', {}).length,
  };
}

describe('Administrator-only writes', () => {
  // @spec MDATA-WRITE-001, MDATA-REC-014, MDATA-WRITE-021
  it.each(['qas', 'qaLead', 'opsLead', 'director'])('answers 403 FORBIDDEN with details.action to %s on every 2c create and action', async (key) => {
    const revBefore = server.repo.storeRev();
    const before = guardedState();
    for (const write of twoCWrites(baseline.careNavigator.id)) {
      const res = await write.send(clients[key]);
      expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: write.action } });
    }
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(guardedState()).toEqual(before);
  });

  // @spec MDATA-WRITE-001
  it('answers 403 FORBIDDEN to Operational Personnel on every 2c create and on the program and settings actions', async () => {
    const revBefore = server.repo.storeRev();
    for (const write of twoCWrites(baseline.careNavigator.id)) {
      const res = await write.send(clients.opsPersonnel);
      if (write.action === 'careNavigators.deactivate') {
        // Not visible to this user (no evaluation was ever assigned to them): Check order step 9.
        expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
      } else {
        expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: write.action } });
      }
    }
    expect(server.repo.storeRev()).toBe(revBefore);
  });
});

describe('request conventions', () => {
  // @spec MDATA-WRITE-002
  it('answers 422 at header.Idempotency-Key when a 2c create or action has no Idempotency-Key', async () => {
    const revBefore = server.repo.storeRev();
    for (const write of twoCWrites(baseline.careNavigator.id, { idempotencyKey: null })) {
      const res = await write.send(client);
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    }
    expect(server.repo.storeRev()).toBe(revBefore);
  });

  // @spec MDATA-WRITE-003
  it('answers 422 at baseVersion when activate, deactivate or updateOrganization has no baseVersion', async () => {
    const revBefore = server.repo.storeRev();
    expectErrorEnvelope(await client.action('programs', 'HAVEN', 'activate', {}), { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });
    expectErrorEnvelope(await client.action('careNavigators', baseline.careNavigator.id, 'deactivate', {}), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['baseVersion'],
    });
    expectErrorEnvelope(await client.action('settings', 'settings', 'updateOrganization', { organization: { ...ORGANIZATION } }), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['baseVersion'],
    });
    expect(server.repo.storeRev()).toBe(revBefore);
  });

  // @spec MDATA-WRITE-003
  it('answers 422 at baseVersion when baseVersion is not an integer', async () => {
    expectErrorEnvelope(await client.action('programs', 'HAVEN', 'activate', { baseVersion: '1' }), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['baseVersion'],
    });
    expectErrorEnvelope(await client.action('careNavigators', baseline.careNavigator.id, 'deactivate', { baseVersion: 1.5 }), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['baseVersion'],
    });
    expectErrorEnvelope(await client.action('settings', 'settings', 'updateOrganization', { baseVersion: null, organization: { ...ORGANIZATION } }), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['baseVersion'],
    });
  });

  // @spec MDATA-WRITE-004
  it('commits each 2c create and action as one transaction: storeRev advances by exactly 1', async () => {
    let rev = server.repo.storeRev();
    const rubricName = unique('Rubric W');
    const program = newProgramBody('L1');
    const ids = {};
    const steps = [
      () => client.create('rubrics', { name: rubricName }),
      () => client.create('programs', program),
      () => client.create('flags', flagBody({ code: unique('RF-'), name: unique('Flag W'), programCodes: [program.programCode] })),
      () => client.create('careNavigators', careNavigatorBody({ employeeId: unique('EMP-W'), programCodes: [program.programCode] })),
      () => client.action('programs', program.programCode, 'activate', { baseVersion: 1 }),
      () => client.action('careNavigators', ids.careNavigatorId, 'deactivate', { baseVersion: 1 }),
      () => client.action('settings', 'settings', 'updateOrganization', { baseVersion: settingsVersion(), organization: { ...ORGANIZATION, name: unique('ACME ') } }),
    ];
    for (const step of steps) {
      const res = await step();
      expect(res.status).toBeLessThan(300);
      expect(res.body.meta.storeRev).toBe(rev + 1);
      expect(server.repo.storeRev()).toBe(rev + 1);
      if (res.body.data?.id?.startsWith('CN-')) ids.careNavigatorId = res.body.data.id;
      rev += 1;
    }
  });

  // @spec MDATA-WRITE-004
  it('creates a program and its SLA initialization records in the same commit', async () => {
    const rubric = await created(await client.create('rubrics', { name: unique('Rubric W') }));
    const body = newProgramBody(rubric.code);
    const revBefore = server.repo.storeRev();
    const res = await client.create('programs', body);
    expectActionEnvelope(res, { status: 201, primary: { id: body.programCode, version: 1 } });
    expect(res.body.meta.storeRev).toBe(revBefore + 1);
    const createdRefs = res.body.effects.created;
    expect(createdRefs).toContainEqual({ collection: 'programs', id: body.programCode, version: 1 });
    for (const collection of ['programCalendars', 'programSlaConfigs', 'breachCategories']) {
      expect(createdRefs.some((ref) => ref.collection === collection)).toBe(true);
      expect(server.repo.list(collection, {}).filter((r) => r.programCode === body.programCode).length).toBeGreaterThan(0);
    }
    const stored = server.auditEvents().filter((e) => res.body.meta.auditEventIds.includes(e.id));
    expect(stored).toHaveLength(res.body.meta.auditEventIds.length);
    expect(stored.map((e) => e.action)).toContain('program.created');
  });

  // @spec MDATA-WRITE-004
  it('commits nothing when a 2c create fails', async () => {
    const rubric = await created(await client.create('rubrics', { name: unique('Rubric W') }));
    const body = newProgramBody(rubric.code, { name: '' });
    const revBefore = server.repo.storeRev();
    const res = await client.create('programs', body);
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['name'] });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('programs', body.programCode) ?? null).toBeNull();
    for (const collection of ['programCalendars', 'programSlaConfigs', 'breachCategories']) {
      expect(server.repo.list(collection, {}).filter((r) => r.programCode === body.programCode)).toHaveLength(0);
    }
  });

  // @spec MDATA-WRITE-005
  it('returns the committed record as data in the action shape for each 2c create and action', async () => {
    const rubric = await client.create('rubrics', { name: unique('Rubric W') });
    expectActionEnvelope(rubric, { status: 201, primary: { version: 1 }, created: [{ collection: 'rubrics', id: rubric.body.data.id, version: 1 }], changed: [] });
    expect(rubric.body.data).toEqual(server.repo.get('rubrics', rubric.body.data.id));

    const body = newProgramBody(rubric.body.data.code);
    const code = body.programCode;
    const program = await client.create('programs', body);
    expectActionEnvelope(program, { status: 201, primary: { id: code, version: 1 } });
    expect(program.body.data).toEqual(server.repo.get('programs', code));

    const flag = await client.create('flags', flagBody({ code: unique('RF-'), name: unique('Flag W'), programCodes: [code] }));
    expectActionEnvelope(flag, { status: 201, primary: { version: 1 }, created: [{ collection: 'flags', id: flag.body.data.id, version: 1 }], changed: [] });
    expect(flag.body.data).toEqual(server.repo.get('flags', flag.body.data.id));

    const cn = await client.create('careNavigators', careNavigatorBody({ employeeId: unique('EMP-W'), programCodes: [code] }));
    const cnId = cn.body.data.id;
    expectActionEnvelope(cn, { status: 201, primary: { version: 1 }, created: [{ collection: 'careNavigators', id: cnId, version: 1 }], changed: [] });
    expect(cn.body.data).toEqual(server.repo.get('careNavigators', cnId));

    const activated = await client.action('programs', code, 'activate', { baseVersion: 1 });
    expectActionEnvelope(activated, { primary: { id: code, version: 2 }, created: [], changed: [{ collection: 'programs', id: code, version: 2 }] });
    expect(activated.body.data).toEqual(server.repo.get('programs', code));

    const deactivated = await client.action('careNavigators', cnId, 'deactivate', { baseVersion: 1 });
    expectActionEnvelope(deactivated, { primary: { id: cnId, version: 2 }, created: [], changed: [{ collection: 'careNavigators', id: cnId, version: 2 }] });
    expect(deactivated.body.data).toEqual(server.repo.get('careNavigators', cnId));

    const version = settingsVersion();
    const settings = await client.action('settings', 'settings', 'updateOrganization', { baseVersion: version, organization: { ...ORGANIZATION, name: unique('ACME ') } });
    expectActionEnvelope(settings, { primary: { id: 'settings', version: version + 1 }, created: [], changed: [{ collection: 'settings', id: 'settings', version: version + 1 }] });
    expect(settings.body.data).toEqual(server.repo.get('settings', 'settings'));
  });

  // @spec MDATA-WRITE-006
  it('returns every field error of a 2c create or action at once', async () => {
    const rubric = await created(await client.create('rubrics', { name: unique('Rubric W') }));
    expectErrorEnvelope(await client.create('rubrics', { name: '', description: 'D'.repeat(1001), category: 'C'.repeat(41) }), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['category', 'description', 'name'],
    });
    const body = newProgramBody(rubric.code);
    expectErrorEnvelope(
      await client.create('programs', { ...body, name: '', description: 'P'.repeat(501), rubrics: [{ rubricCode: rubric.code, weight: 0 }] }),
      { status: 422, code: 'VALIDATION_FAILED', fields: ['description', 'name', 'rubrics.0.weight'] },
    );
    await created(await client.create('programs', body));
    expectErrorEnvelope(await client.create('flags', flagBody({ code: unique('RF-'), programCodes: [body.programCode], kind: 'blue_flag', name: '', description: '', severity: 'low' })), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['description', 'kind', 'name', 'severity'],
    });
    expectErrorEnvelope(await client.create('careNavigators', careNavigatorBody({ name: '', employeeId: 'E'.repeat(41), programCodes: [body.programCode] })), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['employeeId', 'name'],
    });
    expectErrorEnvelope(
      await client.action('settings', 'settings', 'updateOrganization', {
        baseVersion: settingsVersion(),
        organization: { name: '', endorsementLine: 'E'.repeat(81), supportContact: 'S'.repeat(201), timezone: 'Mars/Base' },
      }),
      {
        status: 422,
        code: 'VALIDATION_FAILED',
        fields: ['organization.endorsementLine', 'organization.name', 'organization.supportContact', 'organization.timezone'],
      },
    );
  });
});

describe('master-data errors', () => {
  // @spec MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY with details.collection, details.key and the path for a taken flag code', async () => {
    const code = unique('RF-');
    await created(await client.create('flags', flagBody({ code, name: unique('Flag W') })));
    const flagsBefore = server.repo.list('flags', {}).length;
    const revBefore = server.repo.storeRev();
    const res = await client.create('flags', flagBody({ code: ` ${code.toLowerCase()} `, kind: 'critical_failure', severity: 'critical', name: 'Second flag' }));
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['code'], details: { collection: 'flags', key: 'code' } });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.list('flags', {})).toHaveLength(flagsBefore);
  });

  // @spec MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY for a taken rubric name, program name and Care Navigator employee ID', async () => {
    expectErrorEnvelope(await client.create('rubrics', { name: 'greeting' }), {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['name'],
      details: { collection: 'rubrics', key: 'name' },
    });
    expectErrorEnvelope(await client.create('programs', { programCode: 'NORTH', name: 'HAVEN' }), {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['name'],
      details: { collection: 'programs', key: 'name' },
    });
    expectErrorEnvelope(await client.create('careNavigators', careNavigatorBody({ name: 'Riley Chen', employeeId: 'emp-1001' })), {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['employeeId'],
      details: { collection: 'careNavigators', key: 'employeeId' },
    });
  });

  // @spec MDATA-ERR-005
  it('answers 422 VALIDATION_FAILED listing the taken key and the other failure, with details.collection and key', async () => {
    const code = unique('RF-');
    await created(await client.create('flags', flagBody({ code, name: unique('Flag W') })));
    const flagsBefore = server.repo.list('flags', {}).length;
    const careNavigatorsBefore = server.repo.list('careNavigators', {}).length;
    const flag = await client.create('flags', flagBody({ code, programCodes: ['NOWHERE'] }));
    expectErrorEnvelope(flag, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['code', 'programCodes'],
      details: { collection: 'flags', key: 'code' },
    });
    const cn = await client.create('careNavigators', careNavigatorBody({ name: 'Riley Chen', programCodes: ['NOWHERE'] }));
    expectErrorEnvelope(cn, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['employeeId', 'programCodes'],
      details: { collection: 'careNavigators', key: 'employeeId' },
    });
    expect(server.repo.list('flags', {})).toHaveLength(flagsBefore);
    expect(server.repo.list('careNavigators', {})).toHaveLength(careNavigatorsBefore);
  });

  // @spec MDATA-ERR-004
  it('returns master-data errors in the shared envelope, echoing the request ID', async () => {
    const res = await client.create('rubrics', { name: '' }, { headers: { 'X-Request-Id': 'mdata-a8-req-0001' } });
    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['name'] });
    expect(res.headers['x-request-id']).toBe('mdata-a8-req-0001');
    expect(error.details.requestId).toBe('mdata-a8-req-0001');
    expect(Object.keys(res.body)).toEqual(['error']);

    const version = server.repo.get('programs', 'HAVEN').version;
    const stale = await client.action('programs', 'HAVEN', 'activate', { baseVersion: version + 6 });
    const staleError = expectErrorEnvelope(stale, { status: 409, code: 'STALE_VERSION', details: { baseVersion: version + 6, version } });
    expect(staleError.details.latest.id).toBe('HAVEN');

    const missing = await client.action('careNavigators', 'CN-01JA4M2Q7X9K3T5V8B0C6D1E2F', 'deactivate', { baseVersion: 1 });
    expectErrorEnvelope(missing, { status: 404, code: 'NOT_FOUND' });
  });
});

describe('audit events of 2c actions', () => {
  function eventsOf(res) {
    return server.auditEvents().filter((e) => res.body.meta.auditEventIds.includes(e.id));
  }

  // @spec MDATA-AUDIT-007, MDATA-AUDIT-008
  it('records the changed status and the reason on Care Navigator deactivate', async () => {
    const careNavigator = await created(await client.create('careNavigators', careNavigatorBody({ employeeId: unique('EMP-W') })));
    const res = await client.action('careNavigators', careNavigator.id, 'deactivate', { baseVersion: 1, reason: 'Moved to the scheduling team.' });
    expectActionEnvelope(res, { primary: { id: careNavigator.id, version: 2 } });
    const events = eventsOf(res);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'care_navigator.deactivated',
      entityType: 'care_navigator',
      entityId: careNavigator.id,
      actorUserId: ADMIN_ID,
      source: 'user',
      reason: 'Moved to the scheduling team.',
    });
    expect(events[0].changes).toEqual([{ field: 'status', from: 'active', to: 'inactive' }]);
  });

  // @spec MDATA-AUDIT-007, MDATA-AUDIT-008
  it('records the changed status and the reason on program activate', async () => {
    const body = newProgramBody(baseline.rubric.code);
    await created(await client.create('programs', body));
    const res = await client.action('programs', body.programCode, 'activate', { baseVersion: 1, reason: 'Configuration reviewed with the program team.' });
    expectActionEnvelope(res, { primary: { id: body.programCode, version: 2 } });
    const events = eventsOf(res);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'program.activated',
      entityType: 'program',
      entityId: body.programCode,
      programCode: body.programCode,
      actorUserId: ADMIN_ID,
      reason: 'Configuration reviewed with the program team.',
    });
    expect(events[0].changes).toEqual([{ field: 'status', from: 'inactive', to: 'active' }]);
  });

  /**
   * The content fields of a stored record: every field but the envelope
   * stamps and the server-allocated ID (carried as the event's entityId), so
   * a create's `changes` must list each of them from null.
   */
  function contentFieldsOf(record) {
    const envelope = new Set(['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId', 'deleted']);
    return Object.keys(record).filter((key) => !envelope.has(key));
  }

  function expectCreationChanges(event, stored, fields) {
    expect(event.changes).toEqual(fields.map((field) => ({ field, from: null, to: stored[field] })));
    expect([...fields].sort()).toEqual(contentFieldsOf(stored).sort());
    for (const change of event.changes) expect(Object.keys(change).sort()).toEqual(['field', 'from', 'to']);
  }

  // @spec MDATA-AUDIT-007, MDATA-AUDIT-003
  it('lists every stored content field of a new rubric in rubric.created changes, from null', async () => {
    // Rubric codes are L1, L2, ... in creation order (the next after the highest).
    const expectedCode = `L${server.repo.list('rubrics', { includeDeleted: true }).length + 1}`;
    const res = await client.create('rubrics', {
      name: unique('Rubric W'),
      description: 'Opens the call with name and purpose.',
      category: 'Communication',
      ratingGuidance: { 1: 'No greeting.', 5: 'Warm greeting with name and purpose.' },
      naCriteria: 'Never N/A.',
    });
    const rubric = await created(res);
    const [event] = eventsOf(res);
    expect(event).toMatchObject({ action: 'rubric.created', entityType: 'rubric', entityId: rubric.id });
    expectCreationChanges(event, server.repo.get('rubrics', rubric.id), ['code', 'name', 'description', 'category', 'ratingGuidance', 'naCriteria', 'status', 'revision']);
    expect(event.changes[0]).toEqual({ field: 'code', from: null, to: expectedCode });
  });

  // @spec MDATA-AUDIT-007, MDATA-AUDIT-004
  it('lists every stored content field of a new flag in flag.created changes, from null', async () => {
    const res = await client.create('flags', flagBody({ code: unique('RF-'), name: unique('Flag W'), relatedRubricCode: baseline.rubric.code }));
    const flag = await created(res);
    const [event] = eventsOf(res);
    expect(event).toMatchObject({ action: 'flag.created', entityType: 'flag', entityId: flag.id });
    expectCreationChanges(event, server.repo.get('flags', flag.id), ['code', 'kind', 'name', 'description', 'severity', 'relatedRubricCode', 'programCodes', 'status', 'revision']);
    expect(event.changes.find((c) => c.field === 'programCodes')).toEqual({ field: 'programCodes', from: null, to: ['HAVEN'] });
  });

  // @spec MDATA-AUDIT-007, MDATA-AUDIT-005
  it('lists every stored content field of a new Care Navigator in care_navigator.created changes, from null', async () => {
    const res = await client.create('careNavigators', careNavigatorBody({ name: 'Casey Morgan', employeeId: unique('EMP-W') }));
    const careNavigator = await created(res);
    const [event] = eventsOf(res);
    expect(event).toMatchObject({ action: 'care_navigator.created', entityType: 'care_navigator', entityId: careNavigator.id });
    expectCreationChanges(event, server.repo.get('careNavigators', careNavigator.id), ['name', 'employeeId', 'programCodes', 'status']);
  });

  // @spec MDATA-AUDIT-007, MDATA-AUDIT-010
  it('lists every stored content field of a new snippet in snippet.created changes, from null', async () => {
    const res = await client.create('snippets', {
      programCode: 'HAVEN',
      fieldKind: 'rubric_comment',
      title: unique('Greeting skipped W'),
      body: 'Under {rubric} the greeting was skipped.',
      rubricCode: baseline.rubric.code,
      ratingBand: 'low',
    });
    const snippet = await created(res);
    const [event] = eventsOf(res);
    expect(event).toMatchObject({ action: 'snippet.created', entityType: 'snippet', entityId: snippet.id, programCode: 'HAVEN' });
    expectCreationChanges(event, server.repo.get('snippets', snippet.id), ['programCode', 'fieldKind', 'title', 'body', 'rubricCode', 'ratingBand', 'flagCode', 'status']);
  });

  // The program's id is its program code, chosen by the Administrator, so it
  // is listed with the other content fields.
  // @spec MDATA-AUDIT-007, MDATA-AUDIT-001
  it('lists the program code and every other stored field of a new program in program.created changes, from null', async () => {
    const rubric = await created(await client.create('rubrics', { name: unique('Rubric W') }));
    const body = newProgramBody(rubric.code);
    const res = await client.create('programs', body);
    await created(res);
    const [event] = eventsOf(res).filter((e) => e.action === 'program.created');
    const stored = server.repo.get('programs', body.programCode);
    const fields = ['id', 'name', 'description', 'rubrics', 'classificationBands', 'encounterTypes', 'returnReasons', 'status', 'revision'];
    expect(event.changes).toEqual(fields.map((field) => ({ field, from: null, to: stored[field] })));
    expect(event.changes[0]).toEqual({ field: 'id', from: null, to: body.programCode });
    expect(fields.filter((f) => f !== 'id').sort()).toEqual(contentFieldsOf(stored).sort());
  });

  // @spec MDATA-AUDIT-007, MDATA-AUDIT-006
  it('lists only the changed organization fields with their before and after values on a later save', async () => {
    const version = settingsVersion();
    const first = await client.action('settings', 'settings', 'updateOrganization', { baseVersion: version, organization: { ...ORGANIZATION } });
    expectActionEnvelope(first, { primary: { id: 'settings', version: version + 1 } });
    const res = await client.action('settings', 'settings', 'updateOrganization', {
      baseVersion: version + 1,
      organization: { ...ORGANIZATION, name: 'ACME Health', timezone: 'America/Denver' },
    });
    expectActionEnvelope(res, { primary: { id: 'settings', version: version + 2 } });
    const [event] = eventsOf(res);
    expect(event.action).toBe('settings.organization_updated');
    expect(event.changes).toEqual([
      { field: 'organization.name', from: 'ACME', to: 'ACME Health' },
      { field: 'organization.timezone', from: 'America/Chicago', to: 'America/Denver' },
    ]);
  });
});
