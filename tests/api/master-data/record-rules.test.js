// @vitest-environment node
//
// API tests for MDATA's record rules on the sub-slice 2c writes (master-data
// design: Data Model, the text rules under it, Lifecycles, Referential Rules;
// data-platform design: Record envelope, ID formats, Naming). The 2c writes
// are the creates of program, rubric, flag and Care Navigator, program
// `activate`, Care Navigator `deactivate` and `updateOrganization`.
//
// The server is the in-process Groundline server with the real IAM, MDATA and
// SLA components (tests/helpers/server/mdata-test-server.js), a temporary
// store, the manual clock at 2026-10-05T14:00:00.000Z and the Administrator
// test account signed in.
//
// Assumptions fixed by these tests where the designs leave a detail open:
//   - an unknown action name or an HTTP DELETE on a master record matches no
//     route and answers 404 NOT_FOUND (data-platform design, Module contracts,
//     Routes);
//   - a newly set program reference that names no program fails at the path
//     `programCodes` (MDATA-FLAG-016, MDATA-CN-010).
//
// Test data only: every name, code and employee ID is fictional.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import { MDATA_START_ISO, startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN_ID = IAM_TEST_ACCOUNTS.admin.id;
const ULID = '[0-7][0-9A-HJKMNP-TV-Z]{25}';

function prefixedIdRe(prefix) {
  return new RegExp(`^${prefix}-${ULID}$`);
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const RUBRIC_BODY = Object.freeze({ name: 'Greeting', description: 'Opens the call with name and purpose.' });

function programBody(rubricCode, overrides = {}) {
  return {
    programCode: 'HAVEN',
    name: 'Haven',
    description: 'Care navigation pilot program.',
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

const ORGANIZATION = Object.freeze({
  name: 'ACME',
  endorsementLine: 'CARE NETWORK · CALL QUALITY',
  supportContact: '',
  timezone: 'America/Chicago',
});

let server;
let client;

beforeEach(async () => {
  server = await startMasterDataServer();
  client = server.client;
});

afterEach(async () => {
  await closeAllTestServers();
});

async function created(res) {
  expectActionEnvelope(res, { status: 201 });
  return res.body.data;
}

/** Creates rubric L1 and the program HAVEN that assigns it (Inactive, complete). */
async function createRubricAndProgram() {
  const rubric = await created(await client.create('rubrics', RUBRIC_BODY));
  const program = await created(await client.create('programs', programBody(rubric.code)));
  return { rubric, program };
}

async function createAllFour() {
  const { rubric, program } = await createRubricAndProgram();
  const flag = await created(await client.create('flags', flagBody()));
  const careNavigator = await created(await client.create('careNavigators', careNavigatorBody()));
  return { rubric, program, flag, careNavigator };
}

describe('record envelope on the 2c creates', () => {
  // @spec MDATA-REC-001
  it('stamps id, version 1, created and updated instants from the clock and the Administrator on every 2c create', async () => {
    server.clock.advance(90_000);
    const atIso = '2026-10-05T14:01:30.000Z';
    const records = await createAllFour();
    for (const [collection, record] of [
      ['rubrics', records.rubric],
      ['programs', records.program],
      ['flags', records.flag],
      ['careNavigators', records.careNavigator],
    ]) {
      expect(typeof record.id).toBe('string');
      expect(record.version).toBe(1);
      expect(record.createdAtIso).toBe(atIso);
      expect(record.updatedAtIso).toBe(atIso);
      expect(record.createdByUserId).toBe(ADMIN_ID);
      expect(record.updatedByUserId).toBe(ADMIN_ID);
      const stored = server.repo.get(collection, record.id);
      expect(stored.version).toBe(1);
      expect(stored.createdAtIso).toBe(atIso);
      expect(stored.updatedAtIso).toBe(atIso);
      expect(stored.createdByUserId).toBe(ADMIN_ID);
      expect(stored.updatedByUserId).toBe(ADMIN_ID);
    }
  });

  // @spec MDATA-REC-001
  it('stamps the settings singleton on updateOrganization, keeping its creation stamp', async () => {
    server.clock.advance(120_000);
    const res = await client.action('settings', 'settings', 'updateOrganization', { baseVersion: 1, organization: { ...ORGANIZATION } });
    expectActionEnvelope(res, { primary: { id: 'settings', version: 2 } });
    const settings = res.body.data;
    expect(settings.id).toBe('settings');
    expect(settings.version).toBe(2);
    expect(settings.createdAtIso).toBe(MDATA_START_ISO);
    expect(settings.createdByUserId).toBeNull();
    expect(settings.updatedAtIso).toBe('2026-10-05T14:02:00.000Z');
    expect(settings.updatedByUserId).toBe(ADMIN_ID);
  });

  // @spec MDATA-REC-002
  it('sets deleted to null on rubric, flag and Care Navigator and leaves it off the program', async () => {
    const { rubric, program, flag, careNavigator } = await createAllFour();
    expect(rubric.deleted).toBeNull();
    expect(flag.deleted).toBeNull();
    expect(careNavigator.deleted).toBeNull();
    expect('deleted' in program).toBe(false);
    expect(server.repo.get('rubrics', rubric.id).deleted).toBeNull();
    expect(server.repo.get('flags', flag.id).deleted).toBeNull();
    expect(server.repo.get('careNavigators', careNavigator.id).deleted).toBeNull();
    expect('deleted' in server.repo.get('programs', 'HAVEN')).toBe(false);
  });

  // @spec MDATA-REC-003
  it('stores status: the program inactive, the rubric, flag and Care Navigator active', async () => {
    const { rubric, program, flag, careNavigator } = await createAllFour();
    expect(program.status).toBe('inactive');
    expect(rubric.status).toBe('active');
    expect(flag.status).toBe('active');
    expect(careNavigator.status).toBe('active');
    expect(server.repo.get('programs', 'HAVEN').status).toBe('inactive');
    expect(server.repo.get('rubrics', rubric.id).status).toBe('active');
    expect(server.repo.get('flags', flag.id).status).toBe('active');
    expect(server.repo.get('careNavigators', careNavigator.id).status).toBe('active');
  });

  // @spec MDATA-REC-003
  it('stores the new status after program activate and Care Navigator deactivate', async () => {
    const { careNavigator } = await createAllFour();
    const activated = await client.action('programs', 'HAVEN', 'activate', { baseVersion: 1 });
    expectActionEnvelope(activated, { primary: { id: 'HAVEN', version: 2 } });
    expect(server.repo.get('programs', 'HAVEN').status).toBe('active');
    const deactivated = await client.action('careNavigators', careNavigator.id, 'deactivate', { baseVersion: 1 });
    expectActionEnvelope(deactivated, { primary: { id: careNavigator.id, version: 2 } });
    expect(server.repo.get('careNavigators', careNavigator.id).status).toBe('inactive');
  });

  // @spec MDATA-REC-006
  it('sets revision 1 on a new program, rubric and flag, and gives a Care Navigator no revision', async () => {
    const { rubric, program, flag, careNavigator } = await createAllFour();
    expect(program.revision).toBe(1);
    expect(rubric.revision).toBe(1);
    expect(flag.revision).toBe(1);
    expect('revision' in careNavigator).toBe(false);
  });

  // @spec MDATA-REC-007
  it('bumps version but not revision when a program is activated (status is not revision-bearing)', async () => {
    await createRubricAndProgram();
    const res = await client.action('programs', 'HAVEN', 'activate', { baseVersion: 1 });
    expectActionEnvelope(res, { primary: { id: 'HAVEN', version: 2 } });
    expect(res.body.data.version).toBe(2);
    expect(res.body.data.revision).toBe(1);
    const stored = server.repo.get('programs', 'HAVEN');
    expect(stored.version).toBe(2);
    expect(stored.revision).toBe(1);
  });
});

describe('text rules', () => {
  // @spec MDATA-REC-008
  it('trims names, labels and codes on every 2c create', async () => {
    const rubric = await created(await client.create('rubrics', { name: '   Greeting  ' }));
    expect(rubric.name).toBe('Greeting');
    const program = await created(
      await client.create('programs', programBody(rubric.code, { programCode: '  haven ', name: '\t Haven  ', encounterTypes: [{ label: '  Inbound call   ' }] })),
    );
    expect(program.id).toBe('HAVEN');
    expect(program.name).toBe('Haven');
    expect(program.encounterTypes.map((e) => e.label)).toEqual(['Inbound call']);
    const flag = await created(await client.create('flags', flagBody({ code: '  rf-04 ', name: '  Missed callback ' })));
    expect(flag.code).toBe('RF-04');
    expect(flag.name).toBe('Missed callback');
    const careNavigator = await created(await client.create('careNavigators', careNavigatorBody({ name: ' Jordan Rivers  ', employeeId: '  EMP-1001 ' })));
    expect(careNavigator.name).toBe('Jordan Rivers');
    expect(careNavigator.employeeId).toBe('EMP-1001');
    expect(server.repo.get('careNavigators', careNavigator.id).name).toBe('Jordan Rivers');
  });

  // @spec MDATA-REC-009
  it("rejects a program name 'Lu\\ncid' with 422 at name and stores nothing", async () => {
    const rubric = await created(await client.create('rubrics', RUBRIC_BODY));
    const revBefore = server.repo.storeRev();
    const res = await client.create('programs', programBody(rubric.code, { name: 'Lu\ncid' }));
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['name'] });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('programs', 'HAVEN') ?? null).toBeNull();
  });

  // @spec MDATA-REC-009
  it('rejects line breaks in rubric, flag and Care Navigator names and codes and in encounter type labels at the field path', async () => {
    const rubric = await created(await client.create('rubrics', RUBRIC_BODY));
    expectErrorEnvelope(await client.create('rubrics', { name: 'Active\r\nlistening' }), { status: 422, code: 'VALIDATION_FAILED', fields: ['name'] });
    expectErrorEnvelope(
      await client.create('programs', programBody(rubric.code, { encounterTypes: [{ label: 'Inbound\ncall' }] })),
      { status: 422, code: 'VALIDATION_FAILED', fields: ['encounterTypes.0.label'] },
    );
    await created(await client.create('programs', programBody(rubric.code)));
    expectErrorEnvelope(await client.create('flags', flagBody({ name: 'Missed\ncallback' })), { status: 422, code: 'VALIDATION_FAILED', fields: ['name'] });
    expectErrorEnvelope(await client.create('flags', flagBody({ code: 'RF\n04' })), { status: 422, code: 'VALIDATION_FAILED', fields: ['code'] });
    expectErrorEnvelope(await client.create('careNavigators', careNavigatorBody({ name: 'Jordan\nRivers' })), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['name'],
    });
    expect(server.repo.list('flags', {})).toHaveLength(0);
    expect(server.repo.list('careNavigators', {})).toHaveLength(0);
  });

  // Codes are single-line fields too: the program references on a flag, a
  // Care Navigator and a snippet, and the snippet title, are trimmed; the
  // organization settings fields are trimmed on save.
  // @spec MDATA-REC-008
  it('trims program code references, the snippet title and the organization settings fields', async () => {
    await createRubricAndProgram();
    const flag = await created(await client.create('flags', flagBody({ programCodes: ['  HAVEN '] })));
    expect(flag.programCodes).toEqual(['HAVEN']);
    expect(server.repo.get('flags', flag.id).programCodes).toEqual(['HAVEN']);
    const careNavigator = await created(await client.create('careNavigators', careNavigatorBody({ programCodes: ['\tHAVEN  '] })));
    expect(server.repo.get('careNavigators', careNavigator.id).programCodes).toEqual(['HAVEN']);
    const snippet = await created(
      await client.create('snippets', { programCode: '  HAVEN ', fieldKind: 'rubric_comment', title: '  Callback not confirmed   ', body: 'The callback was not confirmed.' }),
    );
    expect(snippet.programCode).toBe('HAVEN');
    expect(snippet.title).toBe('Callback not confirmed');
    expect(server.repo.get('snippets', snippet.id)).toMatchObject({ programCode: 'HAVEN', title: 'Callback not confirmed' });

    const res = await client.action('settings', 'settings', 'updateOrganization', {
      baseVersion: 1,
      organization: { name: '  ACME  ', endorsementLine: ' ACME · CALL QUALITY ', supportContact: '  support@example.test ', timezone: ' America/Chicago ' },
    });
    expectActionEnvelope(res, { primary: { id: 'settings', version: 2 } });
    expect(server.repo.get('settings', 'settings').organization).toEqual({
      name: 'ACME',
      endorsementLine: 'ACME · CALL QUALITY',
      supportContact: 'support@example.test',
      timezone: 'America/Chicago',
    });
  });

  // @spec MDATA-REC-009
  it('rejects a line break in a program code and in a program code reference at the field path, storing nothing', async () => {
    const rubric = await created(await client.create('rubrics', RUBRIC_BODY));
    const revBefore = server.repo.storeRev();
    expectErrorEnvelope(await client.create('programs', programBody(rubric.code, { programCode: 'HAVEN\n' })), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['programCode'],
    });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.list('programs', {})).toHaveLength(0);

    await created(await client.create('programs', programBody(rubric.code)));
    const revAfterProgram = server.repo.storeRev();
    expectErrorEnvelope(await client.create('flags', flagBody({ programCodes: ['HAVEN\n'] })), { status: 422, code: 'VALIDATION_FAILED', fields: ['programCodes'] });
    expectErrorEnvelope(await client.create('careNavigators', careNavigatorBody({ programCodes: ['LU\nCID'] })), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['programCodes'],
    });
    expectErrorEnvelope(
      await client.create('snippets', { programCode: 'HAVEN\r\n', fieldKind: 'rubric_comment', title: 'Callback not confirmed', body: 'The callback was not confirmed.' }),
      { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] },
    );
    expect(server.repo.storeRev()).toBe(revAfterProgram);
    expect(server.repo.list('flags', {})).toHaveLength(0);
    expect(server.repo.list('careNavigators', {})).toHaveLength(0);
    expect(server.repo.list('snippets', {})).toHaveLength(0);
  });

  // Reasons are multiline text: the activate and deactivate reasons reach the
  // audit event normalized.
  // @spec MDATA-REC-010, MDATA-AUDIT-008
  it('normalizes an action reason: \\r\\n becomes \\n and the ends are trimmed in the audit event', async () => {
    const { careNavigator } = await createAllFour();
    const activated = await client.action('programs', 'HAVEN', 'activate', { baseVersion: 1, reason: '  Pilot reviewed.\r\nApproved by the board.  \r\n' });
    expectActionEnvelope(activated, { primary: { id: 'HAVEN', version: 2 } });
    const deactivated = await client.action('careNavigators', careNavigator.id, 'deactivate', { baseVersion: 1, reason: '\r\n  Left the team.\r\nRecords kept.  ' });
    expectActionEnvelope(deactivated, { primary: { id: careNavigator.id, version: 2 } });

    const events = server.repo.list('auditEvents', {});
    const [programEvent] = events.filter((e) => e.action === 'program.activated');
    const [careNavigatorEvent] = events.filter((e) => e.action === 'care_navigator.deactivated');
    expect(programEvent.reason).toBe('Pilot reviewed.\nApproved by the board.');
    expect(careNavigatorEvent.reason).toBe('Left the team.\nRecords kept.');
  });

  // @spec MDATA-REC-010
  it('converts \\r\\n to \\n and trims multiline text, keeping inner spacing', async () => {
    const rubric = await created(
      await client.create('rubrics', {
        name: 'Greeting',
        description: '  Opens the call.  \r\nStates the purpose.\r\n\r\n  ',
        ratingGuidance: { 1: '  Missed the greeting.\r\nNo name given.  ' },
        naCriteria: '\r\nOnly when the caller hangs up first.\r\n',
      }),
    );
    expect(rubric.description).toBe('Opens the call.  \nStates the purpose.');
    expect(rubric.ratingGuidance['1']).toBe('Missed the greeting.\nNo name given.');
    expect(rubric.naCriteria).toBe('Only when the caller hangs up first.');
    const program = await created(
      await client.create('programs', programBody(rubric.code, { description: '\r\n  Care navigation pilot.\r\nSecond line.  ' })),
    );
    expect(program.description).toBe('Care navigation pilot.\nSecond line.');
    const flag = await created(await client.create('flags', flagBody({ description: ' No callback was booked.\r\nThe caller had to call back. ' })));
    expect(flag.description).toBe('No callback was booked.\nThe caller had to call back.');
    expect(server.repo.get('flags', flag.id).description).toBe('No callback was booked.\nThe caller had to call back.');
  });

  // @spec MDATA-REC-011
  it('counts a limit on the normalized text: a 1,000-character description with 2 CRLFs passes', async () => {
    const normalized = `${'A'.repeat(332)}\n${'B'.repeat(333)}\n${'C'.repeat(333)}`;
    expect(normalized).toHaveLength(1000);
    const raw = normalized.replaceAll('\n', '\r\n');
    expect(raw).toHaveLength(1002);
    const rubric = await created(await client.create('rubrics', { name: 'Greeting', description: raw }));
    expect(rubric.description).toBe(normalized);
    expect(server.repo.get('rubrics', rubric.id).description).toHaveLength(1000);
  });

  // @spec MDATA-REC-011
  it('counts limits on the trimmed text and rejects one character over', async () => {
    const padded = `   ${'D'.repeat(1000)}   `;
    const rubric = await created(await client.create('rubrics', { name: `  ${'N'.repeat(80)}  `, description: padded }));
    expect(rubric.name).toHaveLength(80);
    expect(rubric.description).toHaveLength(1000);
    const over = `${'A'.repeat(333)}\r\n${'B'.repeat(333)}\r\n${'C'.repeat(333)}`; // 1,001 once normalized
    expectErrorEnvelope(await client.create('rubrics', { name: 'Empathy', description: over }), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['description'],
    });
    expectErrorEnvelope(await client.create('rubrics', { name: 'N'.repeat(81) }), { status: 422, code: 'VALIDATION_FAILED', fields: ['name'] });
  });
});

describe('identifiers', () => {
  // @spec MDATA-REC-012
  it('allocates RUB, FLG, CN and ENT ids, uses the code as the program id and settings as the singleton id', async () => {
    const { rubric, program, flag, careNavigator } = await createAllFour();
    expect(rubric.id).toMatch(prefixedIdRe('RUB'));
    expect(flag.id).toMatch(prefixedIdRe('FLG'));
    expect(careNavigator.id).toMatch(prefixedIdRe('CN'));
    expect(program.id).toBe('HAVEN');
    expect(program.encounterTypes).toHaveLength(1);
    expect(program.encounterTypes[0].id).toMatch(prefixedIdRe('ENT'));
    expect(program.encounterTypes[0].status).toBe('active');
    const settings = await client.action('settings', 'settings', 'updateOrganization', { baseVersion: 1, organization: { ...ORGANIZATION } });
    expectActionEnvelope(settings, { primary: { id: 'settings', version: 2 } });
    expect(server.repo.list('settings', {}).map((s) => s.id)).toEqual(['settings']);
  });

  // @spec MDATA-REC-012
  it('keeps every id through program activate and Care Navigator deactivate', async () => {
    const { program, careNavigator } = await createAllFour();
    const activated = await client.action('programs', 'HAVEN', 'activate', { baseVersion: 1 });
    expectActionEnvelope(activated, { primary: { id: 'HAVEN', version: 2 } });
    expect(activated.body.data.encounterTypes[0].id).toBe(program.encounterTypes[0].id);
    const deactivated = await client.action('careNavigators', careNavigator.id, 'deactivate', { baseVersion: 1 });
    expectActionEnvelope(deactivated, { primary: { id: careNavigator.id, version: 2 } });
    expect(server.repo.list('careNavigators', {}).map((c) => c.id)).toEqual([careNavigator.id]);
  });

  // @spec MDATA-REC-012
  it('rejects an id sent by the client', async () => {
    const res = await client.create('rubrics', { id: 'RUB-01JA4M2Q7X9K3T5V8B0C6D1E2F', name: 'Tone' });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['id'] });
    expect(server.repo.list('rubrics', {})).toHaveLength(0);
  });
});

describe('no purge', () => {
  // @spec MDATA-REC-013
  it('serves no delete or purge route for a program and no purge route or HTTP DELETE for the other master records', async () => {
    const { rubric, flag, careNavigator } = await createAllFour();
    const revBefore = server.repo.storeRev();

    expectErrorEnvelope(await client.action('programs', 'HAVEN', 'delete', { baseVersion: 1 }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await client.action('programs', 'HAVEN', 'purge', { baseVersion: 1 }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await client.action('rubrics', rubric.id, 'purge', { baseVersion: 1 }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await client.action('flags', flag.id, 'purge', { baseVersion: 1 }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await client.action('careNavigators', careNavigator.id, 'purge', { baseVersion: 1 }), { status: 404, code: 'NOT_FOUND' });
    for (const path of ['/api/programs/HAVEN', `/api/rubrics/${rubric.id}`, `/api/flags/${flag.id}`, `/api/care-navigators/${careNavigator.id}`]) {
      expectErrorEnvelope(await client.raw('DELETE', path, { body: {} }), { status: 404, code: 'NOT_FOUND' });
    }

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('programs', 'HAVEN').version).toBe(1);
    expect(server.repo.get('rubrics', rubric.id).version).toBe(1);
    expect(server.repo.get('flags', flag.id).version).toBe(1);
    expect(server.repo.get('careNavigators', careNavigator.id).version).toBe(1);
  });

  // @spec MDATA-REC-013
  it('serves no purge route and no HTTP DELETE for a snippet', async () => {
    await createRubricAndProgram();
    const snippet = await created(
      await client.create('snippets', { programCode: 'HAVEN', fieldKind: 'coaching_notes', title: 'Callback reminder', body: 'Confirm the callback time with the caller.' }),
    );
    const revBefore = server.repo.storeRev();

    expectErrorEnvelope(await client.action('snippets', snippet.id, 'purge', { baseVersion: 1 }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await client.raw('POST', `/api/snippets/${snippet.id}/actions/purge`, { body: { baseVersion: 1 } }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await client.raw('DELETE', `/api/snippets/${snippet.id}`, { body: {} }), { status: 404, code: 'NOT_FOUND' });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('snippets', snippet.id)).toMatchObject({ id: snippet.id, version: 1, deleted: null, status: 'active' });
    expect(server.repo.list('snippets', {})).toHaveLength(1);
  });

  // @spec MDATA-REC-013
  it('keeps a deactivated Care Navigator in the store', async () => {
    const { careNavigator } = await createAllFour();
    const res = await client.action('careNavigators', careNavigator.id, 'deactivate', { baseVersion: 1 });
    expectActionEnvelope(res, { primary: { id: careNavigator.id, version: 2 } });
    const stored = server.repo.get('careNavigators', careNavigator.id);
    expect(stored.status).toBe('inactive');
    expect(stored.deleted).toBeNull();
    expect(server.repo.list('careNavigators', {})).toHaveLength(1);
  });
});

describe('server-side validation', () => {
  // @spec MDATA-REC-014
  it("validates on the server even when the body carries a client-side 'valid' marker", async () => {
    const res = await client.create('rubrics', { name: '', description: 'Checks the opening.', valid: true });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['name', 'valid'] });
    expect(server.repo.list('rubrics', {})).toHaveLength(0);

    await createRubricAndProgram();
    const cn = await client.create('careNavigators', { name: 'J'.repeat(121), programCodes: ['HAVEN'], formValid: true });
    expectErrorEnvelope(cn, { status: 422, code: 'VALIDATION_FAILED', fields: ['formValid', 'name'] });
    expect(server.repo.list('careNavigators', {})).toHaveLength(0);
  });

  // @spec MDATA-REC-014
  it('applies the same server rules to a body without a marker', async () => {
    const res = await client.create('rubrics', { name: '', description: 'Checks the opening.' });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['name'] });
    expect(server.repo.list('rubrics', {})).toHaveLength(0);
  });
});

describe('program references', () => {
  // @spec MDATA-REC-015
  it('stores flag and Care Navigator programCodes as program codes and refuses a program name', async () => {
    await created(await client.create('programs', { programCode: 'LCD', name: 'HAVENCARE' }));

    const flag = await created(await client.create('flags', flagBody({ programCodes: ['LCD'] })));
    expect(flag.programCodes).toEqual(['LCD']);
    expect(server.repo.get('flags', flag.id).programCodes).toEqual(['LCD']);
    const careNavigator = await created(await client.create('careNavigators', careNavigatorBody({ programCodes: ['LCD'] })));
    expect(careNavigator.programCodes).toEqual(['LCD']);
    expect(server.repo.get('careNavigators', careNavigator.id).programCodes).toEqual(['LCD']);

    const revBefore = server.repo.storeRev();
    expectErrorEnvelope(await client.create('flags', flagBody({ code: 'RF-07', programCodes: ['HAVENCARE'] })), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['programCodes'],
    });
    expectErrorEnvelope(await client.create('careNavigators', careNavigatorBody({ employeeId: 'EMP-1002', programCodes: ['HAVENCARE'] })), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['programCodes'],
    });
    expect(server.repo.storeRev()).toBe(revBefore);
  });

  // @spec MDATA-REC-015
  it("stores a snippet's programCode as the program code and refuses the program's name", async () => {
    await created(await client.create('programs', { programCode: 'LCD', name: 'HAVENCARE' }));
    const snippet = await created(
      await client.create('snippets', { programCode: 'LCD', fieldKind: 'rubric_comment', title: 'Callback not confirmed', body: 'The callback was not confirmed.' }),
    );
    expect(snippet.programCode).toBe('LCD');
    expect(server.repo.get('snippets', snippet.id).programCode).toBe('LCD');

    const revBefore = server.repo.storeRev();
    expectErrorEnvelope(
      await client.create('snippets', { programCode: 'HAVENCARE', fieldKind: 'rubric_comment', title: 'Second snippet', body: 'Another wording.' }),
      { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] },
    );
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.list('snippets', {}).map((s) => s.programCode)).toEqual(['LCD']);
  });

  // @spec MDATA-REF-001
  it('accepts a create that references a program created earlier in the same serialized writer, read through tx', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const blocker = server.repo.transact(async () => {
      await gate;
      return null;
    }, { source: 'system', actor: { system: true, jobName: null } });

    const programP = client.create('programs', { programCode: 'NORTH', name: 'North Region' });
    await pause(30);
    // When this request arrives, the committed snapshot holds no NORTH; the
    // check must read the program through the flag's own transaction.
    expect(server.repo.get('programs', 'NORTH') ?? null).toBeNull();
    const flagP = client.create('flags', flagBody({ code: 'RF-11', programCodes: ['NORTH'] }));
    await pause(30);
    release();
    await blocker;

    const programRes = await programP;
    const flagRes = await flagP;
    expectActionEnvelope(programRes, { status: 201, primary: { id: 'NORTH', version: 1 } });
    expectActionEnvelope(flagRes, { status: 201, primary: { version: 1 } });
    expect(flagRes.body.data.programCodes).toEqual(['NORTH']);
    expect(flagRes.body.meta.storeRev).toBe(programRes.body.meta.storeRev + 1);
  });

  // @spec MDATA-REF-001
  it('refuses a create whose program is created only after it in the writer queue', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const blocker = server.repo.transact(async () => {
      await gate;
      return null;
    }, { source: 'system', actor: { system: true, jobName: null } });

    const flagP = client.create('flags', flagBody({ code: 'RF-12', programCodes: ['SOUTH'] }));
    await pause(30);
    const programP = client.create('programs', { programCode: 'SOUTH', name: 'South Region' });
    await pause(30);
    release();
    await blocker;

    expectErrorEnvelope(await flagP, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCodes'] });
    expectActionEnvelope(await programP, { status: 201, primary: { id: 'SOUTH', version: 1 } });
    expect(server.repo.list('flags', {})).toHaveLength(0);
  });
});
