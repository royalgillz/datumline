// @vitest-environment node
//
// API tests for the program update action (slice 10, sub-slice 10a, area A3):
// POST /api/programs/:programCode/actions/update, its field rules shared with
// the program create, the completeness check while the program is Active,
// the replacement of present fields, the refused fields, the
// program.updated audit event with its `changes`, and the configuration
// change reaching the draft configuration query at once, without SLA-style
// governance.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Data Model, Program: `id` is the immutable program code; `name` 1 to
//     80 characters, unique case-insensitively among all programs;
//     `description` at most 500; `rubrics` ordered `[{ rubricCode, weight }]`,
//     no duplicate codes, each code naming a rubric that is Active and not
//     deleted at the time it is added, each weight an integer from 1 to 100;
//     `classificationBands` exactly four `{ key, minScore }` bands in the
//     order meets_standard, medium, high, critical with
//     `100 >= meets_standard > medium > high > 0` and critical 0; a program is
//     complete when it has at least one rubric, every assigned rubric is
//     Active and not deleted, the weights total exactly 100, the bands are
//     valid, at least one encounter type and one return reason are Active;
//   - Lifecycles, Program lifecycle: configuration edits on an Active program
//     must keep it complete; on an Inactive program, field rules only;
//   - Referential Rules: historical references are never rechecked;
//   - Configuration Changes and Revisions: a change applies immediately to
//     new evaluations and never-submitted drafts through the draft
//     configuration; one audit event with `changes: [{ field, from, to }]`
//     for every changed field and the optional `reason`; Administrators apply
//     configuration changes directly, without SLA's request, approval and
//     scheduled-activation governance;
//   - Write Actions and Errors: `POST /api/programs/:programCode/actions/update`
//     with any of `name`, `description`, `rubrics`, `classificationBands`,
//     `reason?`, a present field replacing the stored value; the program
//     action names; `409 DUPLICATE_KEY` only when uniqueness is the sole
//     failure (MDATA-ERR-005); audit code `program.updated`;
// and docs/intent/data-platform/data-platform-design.md (Endpoint style,
// Error envelope, every record action carries `baseVersion`, a request that
// matches no route answers `404 NOT_FOUND`).
//
// Module (slice-10 plan, area A3): `programs.update` in
// server/services/master-data/handlers.js with the body schema
// `programUpdateSchema` in src/domain/schemas/master-data.js. The tests reach
// it only through HTTP. MDATA-RTN-020 (a `returnReasons` field refused) is
// area A4's and is not exercised here.
//
// Assumptions where no design fixes the detail:
//   - completeness failures of an update use the same paths and messages as
//     the activation check (`rubrics` for the rubric count and the weight
//     total, `rubrics.<i>` for an assigned rubric that is no longer Active);
//   - `program.updated` may list `revision` among its `changes`; when it
//     does, the entry reads the old and new revision.
//
// Test data only: every name below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import { MDATA_START_ISO, startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { prepareMasterDataStore, startFromDocument } from '../../helpers/server/mdata-store-setup.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const HAVEN = 'HAVEN';
const OTHER = 'OTHER';
const SEEDED_ISO = '2026-09-01T12:00:00.000Z';
const ONE_MINUTE_MS = 60 * 1000;
const ONE_MINUTE_LATER_ISO = new Date(Date.parse(MDATA_START_ISO) + ONE_MINUTE_MS).toISOString();
const UPDATE_REASON = 'Weights rebalanced after the pilot calibration session.';

const DEFAULT_BANDS = Object.freeze([
  { key: 'meets_standard', minScore: 85 },
  { key: 'medium', minScore: 75 },
  { key: 'high', minScore: 65 },
  { key: 'critical', minScore: 0 },
]);

const HAVEN_RUBRICS = Object.freeze([
  { rubricCode: 'L1', weight: 60 },
  { rubricCode: 'L2', weight: 40 },
]);

/** The program actions MDATA-WRITE-008 names. */
const PROGRAM_ACTIONS = Object.freeze([
  'update',
  'activate',
  'deactivate',
  'addEncounterType',
  'updateEncounterType',
  'removeEncounterType',
  'addReturnReason',
  'updateReturnReason',
  'removeReturnReason',
]);

/** The SLA records a program create initializes; a program update must leave them alone. */
const SLA_COLLECTIONS = Object.freeze(['programCalendars', 'programSlaConfigs', 'breachCategories']);

function storedRubric(n, { status = 'active', deleted = null } = {}) {
  return {
    id: `RUB-${testUlid(100 + n, Date.parse(SEEDED_ISO))}`,
    version: 1,
    createdAtIso: SEEDED_ISO,
    createdByUserId: ADMIN.id,
    updatedAtIso: SEEDED_ISO,
    updatedByUserId: ADMIN.id,
    deleted,
    code: `L${n}`,
    name: `Test Rubric ${n}`,
    status,
    revision: 1,
  };
}

/** L1 to L4 Active, L5 Inactive, L6 Active and soft-deleted. */
const SEEDED_RUBRICS = Object.freeze([
  storedRubric(1),
  storedRubric(2),
  storedRubric(3),
  storedRubric(4),
  storedRubric(5, { status: 'inactive' }),
  storedRubric(6, { deleted: { atIso: SEEDED_ISO, byUserId: ADMIN.id, reason: 'Created by mistake during testing.' } }),
]);

const band = (meets, medium, high, critical) => [
  { key: 'meets_standard', minScore: meets },
  { key: 'medium', minScore: medium },
  { key: 'high', minScore: high },
  { key: 'critical', minScore: critical },
];

afterEach(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Setup

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/**
 * Creates OTHER ("Other Program", Inactive, L3 weighted 100) and HAVEN
 * ("Haven", L1 60 and L2 40, one encounter type), and activates HAVEN unless
 * `active` is false.
 * @returns {Promise<object>} the stored HAVEN program
 */
async function createPrograms(server, { active = true } = {}) {
  dataOf(await server.client.create('programs', { programCode: OTHER, name: 'Other Program', rubrics: [{ rubricCode: 'L3', weight: 100 }] }), 201, 'Creating OTHER');
  const haven = dataOf(
    await server.client.create('programs', {
      programCode: HAVEN,
      name: 'Haven',
      description: 'Care navigation pilot.',
      rubrics: HAVEN_RUBRICS.map((r) => ({ ...r })),
      encounterTypes: [{ label: 'Inbound call' }],
    }),
    201,
    'Creating HAVEN',
  );
  if (!active) return haven;
  return dataOf(await server.client.action('programs', HAVEN, 'activate', { baseVersion: haven.version }), 200, 'Activating HAVEN');
}

/** A server with the seeded rubrics, OTHER and HAVEN (Active unless `active` is false). */
async function start({ active = true } = {}) {
  const server = await startMasterDataServer({ collections: { rubrics: SEEDED_RUBRICS } });
  const haven = await createPrograms(server, { active });
  return { server, haven };
}

/**
 * A server whose store holds HAVEN (assigning L1 and L2, Active unless
 * `active` is false) with L2 made Inactive after the assignment, as only a
 * direct store edit can leave it.
 */
async function startWithInactiveAssignedRubric({ active }) {
  const { document } = await prepareMasterDataStore({
    serverOptions: { collections: { rubrics: SEEDED_RUBRICS } },
    setup: (server) => createPrograms(server, { active }),
    edit: (doc) => {
      const l2 = doc.rubrics.find((r) => r.code === 'L2');
      l2.status = 'inactive';
      l2.version += 1;
    },
  });
  const server = await startFromDocument(document);
  return { server, haven: server.repo.get('programs', HAVEN) };
}

function update(server, body, programCode = HAVEN) {
  return server.client.action('programs', programCode, 'update', body);
}

function storedProgram(server, code = HAVEN) {
  return server.repo.get('programs', code);
}

function auditEvents(server, action) {
  return server.repo.list('auditEvents', {}).filter((e) => e.action === action);
}

function slaRecords(server) {
  return Object.fromEntries(SLA_COLLECTIONS.map((c) => [c, server.repo.list(c, { includeDeleted: true })]));
}

/** Sends an update expected to fail and asserts it changed nothing: same storeRev, same program, no audit event. */
async function expectUpdateRejected(server, body, { status = 422, code = 'VALIDATION_FAILED', fields, details } = {}) {
  const storeRev = server.repo.storeRev();
  const audits = server.repo.list('auditEvents', {}).length;
  const before = structuredClone(storedProgram(server));
  const res = await update(server, body);
  const error = expectErrorEnvelope(res, { status, code, fields, details });
  expect(server.repo.storeRev()).toBe(storeRev);
  expect(server.repo.list('auditEvents', {})).toHaveLength(audits);
  expect(storedProgram(server)).toEqual(before);
  return error;
}

/** Sends an update expected to succeed; resolves to the response body. */
async function expectUpdated(server, body) {
  const res = await update(server, body);
  return expectActionEnvelope(res, { status: 200, primary: { id: HAVEN, version: body.baseVersion + 1 } });
}

// ---------------------------------------------------------------------------

describe('POST /api/programs/:programCode/actions/update: the action and its body', () => {
  // @spec MDATA-WRITE-008
  it('serves each program action name at /api/programs/:programCode/actions/<name>, and an unknown name matches no route', async () => {
    const { server } = await start();

    for (const name of PROGRAM_ACTIONS) {
      // An empty body reaches the action's body rules (baseVersion is missing), so the route and the action exist.
      const res = await server.client.action('programs', HAVEN, name, {});
      const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(error.fields), `action ${name}`).toContain('baseVersion');
    }

    expectErrorEnvelope(await server.client.action('programs', HAVEN, 'rename', { baseVersion: 2 }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.client.post(`/api/programs/${HAVEN}/update`, { baseVersion: 2, name: 'Haven Renamed' }), { status: 404, code: 'NOT_FOUND' });
    expect(storedProgram(server).name).toBe('Haven');
  });

  // @spec MDATA-WRITE-009, MDATA-PROG-017
  it.each([
    ['name', { name: 'Haven Navigation' }],
    ['description', { description: 'Renamed pilot description.' }],
    ['rubrics', { rubrics: [{ rubricCode: 'L1', weight: 70 }, { rubricCode: 'L2', weight: 30 }] }],
    ['classificationBands', { classificationBands: band(90, 80, 70, 0) }],
  ])('accepts a body carrying only %s and stores that field', async (field, fields) => {
    const { server, haven } = await start();
    const body = await expectUpdated(server, { baseVersion: haven.version, ...fields });

    expect(body.data[field]).toEqual(fields[field]);
    expect(storedProgram(server)[field]).toEqual(fields[field]);
  });

  // @spec MDATA-WRITE-009, MDATA-PROG-017
  it('accepts name, description, rubrics, classificationBands and a reason together and replaces all four fields', async () => {
    const { server, haven } = await start();
    const fields = {
      name: 'Haven Navigation',
      description: 'Pilot program after the first review.',
      rubrics: [
        { rubricCode: 'L2', weight: 30 },
        { rubricCode: 'L4', weight: 30 },
        { rubricCode: 'L1', weight: 40 },
      ],
      classificationBands: band(90, 80, 60, 0),
    };

    const body = await expectUpdated(server, { baseVersion: haven.version, ...fields, reason: UPDATE_REASON });

    expect(body.data).toMatchObject(fields);
    expect(storedProgram(server)).toMatchObject({ ...fields, id: HAVEN, status: 'active' });
  });

  // The update body holds only the four content fields and the reason: the
  // status moves through activate and deactivate.
  // @spec MDATA-WRITE-009
  it('refuses a status field with 422 at status and changes nothing', async () => {
    const { server, haven } = await start();
    await expectUpdateRejected(server, { baseVersion: haven.version, status: 'inactive' }, { fields: ['status'] });
    expect(storedProgram(server).status).toBe('active');
  });
});

describe('POST /api/programs/:programCode/actions/update: refused fields and the program code', () => {
  // @spec MDATA-PROG-020, MDATA-PROG-005
  it.each([
    ['programCode', { programCode: 'NOVA' }],
    ['programCode', { programCode: HAVEN }],
    ['id', { id: 'NOVA' }],
    ['encounterTypes', { encounterTypes: [{ label: 'Outbound call' }] }],
  ])('refuses a body carrying %s with 422 at that field, keeping the program as HAVEN', async (path, extra) => {
    const { server, haven } = await start();

    await expectUpdateRejected(server, { baseVersion: haven.version, name: 'Haven Renamed', ...extra }, { fields: [path] });

    expect(storedProgram(server)).toMatchObject({ id: HAVEN, name: 'Haven', version: haven.version });
    expect(storedProgram(server, 'NOVA')).toBeFalsy();
    expect(server.records('programs').map((p) => p.id).sort()).toEqual([HAVEN, OTHER]);
  });

  // @spec MDATA-PROG-005
  it('keeps the id HAVEN through successive updates: the record is still read at /api/programs/HAVEN', async () => {
    const { server, haven } = await start();
    const first = await expectUpdated(server, { baseVersion: haven.version, name: 'Haven Navigation' });
    await expectUpdated(server, { baseVersion: first.data.version, rubrics: [{ rubricCode: 'L2', weight: 100 }] });

    const read = await server.client.get(`/api/programs/${HAVEN}`);
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({ id: HAVEN, name: 'Haven Navigation', rubrics: [{ rubricCode: 'L2', weight: 100 }] });
    expect(server.records('programs').map((p) => p.id).sort()).toEqual([HAVEN, OTHER]);
  });
});

describe('POST /api/programs/:programCode/actions/update: present fields replace, absent fields stay', () => {
  // @spec MDATA-PROG-017
  it('leaves name, rubrics and bands unchanged when only description is sent', async () => {
    const { server, haven } = await start();
    const before = structuredClone(storedProgram(server));

    await expectUpdated(server, { baseVersion: haven.version, description: 'Only the description changes.' });

    const after = storedProgram(server);
    expect(after.description).toBe('Only the description changes.');
    expect(after.name).toBe(before.name);
    expect(after.rubrics).toEqual(before.rubrics);
    expect(after.classificationBands).toEqual(before.classificationBands);
    expect(after.encounterTypes).toEqual(before.encounterTypes);
    expect(after.returnReasons).toEqual(before.returnReasons);
    expect(after.status).toBe(before.status);
  });

  // @spec MDATA-PROG-017
  it('replaces the whole rubric list, never merging it with the stored one', async () => {
    const { server, haven } = await start();
    const rubrics = [
      { rubricCode: 'L4', weight: 25 },
      { rubricCode: 'L3', weight: 75 },
    ];

    await expectUpdated(server, { baseVersion: haven.version, rubrics });

    expect(storedProgram(server).rubrics).toEqual(rubrics);
    expect(storedProgram(server).name).toBe('Haven');
    expect(storedProgram(server).description).toBe('Care navigation pilot.');
  });

  // @spec MDATA-PROG-017
  it('stores an empty description when description is sent as an empty string', async () => {
    const { server, haven } = await start();
    await expectUpdated(server, { baseVersion: haven.version, description: '' });
    expect(storedProgram(server).description).toBe('');
    expect(storedProgram(server).name).toBe('Haven');
  });
});

describe('POST /api/programs/:programCode/actions/update: name and description', () => {
  // @spec MDATA-PROG-006
  it.each([
    ['', 'empty'],
    ['   ', 'blank after trimming'],
    ['N'.repeat(81), '81 characters'],
  ])('rejects name %j (%s) with 422 at name', async (name) => {
    const { server, haven } = await start();
    await expectUpdateRejected(server, { baseVersion: haven.version, name }, { fields: ['name'] });
  });

  // @spec MDATA-PROG-006
  it('accepts names of 1 and 80 characters', async () => {
    const { server, haven } = await start();
    const one = await expectUpdated(server, { baseVersion: haven.version, name: 'L' });
    expect(storedProgram(server).name).toBe('L');
    await expectUpdated(server, { baseVersion: one.data.version, name: 'N'.repeat(80) });
    expect(storedProgram(server).name).toBe('N'.repeat(80));
  });

  // @spec MDATA-PROG-007
  it("answers 409 DUPLICATE_KEY on name when the new name is another program's name in another case", async () => {
    const { server, haven } = await start();
    await expectUpdateRejected(server, { baseVersion: haven.version, name: 'OTHER PROGRAM' }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['name'],
      details: { collection: 'programs', key: 'name' },
    });
    expect(storedProgram(server).name).toBe('Haven');
  });

  // @spec MDATA-PROG-007
  it('answers 422 VALIDATION_FAILED listing description and name when the name is taken and the description is too long', async () => {
    const { server, haven } = await start();
    await expectUpdateRejected(server, { baseVersion: haven.version, name: 'other program', description: 'd'.repeat(501) }, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['description', 'name'],
      details: { collection: 'programs', key: 'name' },
    });
  });

  // The program's own name in another case equals no other program's name.
  // @spec MDATA-PROG-007
  it("accepts the program's own name in another case", async () => {
    const { server, haven } = await start();
    await expectUpdated(server, { baseVersion: haven.version, name: 'HAVEN' });
    expect(storedProgram(server).name).toBe('HAVEN');
  });

  // @spec MDATA-PROG-008
  it('rejects a description of 501 characters with 422 at description and accepts 500', async () => {
    const { server, haven } = await start();
    await expectUpdateRejected(server, { baseVersion: haven.version, description: 'd'.repeat(501) }, { fields: ['description'] });

    await expectUpdated(server, { baseVersion: haven.version, description: 'd'.repeat(500) });
    expect(storedProgram(server).description).toBe('d'.repeat(500));
  });
});

describe('POST /api/programs/:programCode/actions/update: rubric assignment', () => {
  // @spec MDATA-PROG-010
  it('rejects a repeated rubricCode with 422 at rubrics.1.rubricCode', async () => {
    const { server, haven } = await start();
    await expectUpdateRejected(server, {
      baseVersion: haven.version,
      rubrics: [
        { rubricCode: 'L1', weight: 50 },
        { rubricCode: 'L1', weight: 50 },
      ],
    }, { fields: ['rubrics.1.rubricCode'] });
  });

  // @spec MDATA-PROG-011
  it('rejects adding an Inactive, an unknown and a soft-deleted rubric with 422 at each entry path', async () => {
    const { server, haven } = await start({ active: false });
    await expectUpdateRejected(server, {
      baseVersion: haven.version,
      rubrics: [
        { rubricCode: 'L1', weight: 25 },
        { rubricCode: 'L5', weight: 25 },
        { rubricCode: 'L99', weight: 25 },
        { rubricCode: 'L6', weight: 25 },
      ],
    }, { fields: ['rubrics.1.rubricCode', 'rubrics.2.rubricCode', 'rubrics.3.rubricCode'] });
  });

  // The rule applies to a rubric the update adds: an entry already assigned
  // is a historical reference and is not rechecked on an Inactive program,
  // where completeness does not apply.
  // @spec MDATA-PROG-011, MDATA-PROG-016
  it('accepts keeping an already-assigned rubric that has since become Inactive on an Inactive program', async () => {
    const { server, haven } = await startWithInactiveAssignedRubric({ active: false });
    expect(haven.status).toBe('inactive');
    const rubrics = [
      { rubricCode: 'L2', weight: 50 },
      { rubricCode: 'L1', weight: 50 },
    ];

    await expectUpdated(server, { baseVersion: haven.version, rubrics });

    expect(storedProgram(server).rubrics).toEqual(rubrics);
  });

  // @spec MDATA-PROG-012
  it('rejects weights 0, 101 and 2.5 with 422 at each weight path', async () => {
    const { server, haven } = await start({ active: false });
    await expectUpdateRejected(server, {
      baseVersion: haven.version,
      rubrics: [
        { rubricCode: 'L1', weight: 0 },
        { rubricCode: 'L2', weight: 101 },
        { rubricCode: 'L3', weight: 2.5 },
      ],
    }, { fields: ['rubrics.0.weight', 'rubrics.1.weight', 'rubrics.2.weight'] });
  });

  // @spec MDATA-PROG-012
  it('accepts weights 1 and 100 on an Inactive program', async () => {
    const { server, haven } = await start({ active: false });
    await expectUpdated(server, {
      baseVersion: haven.version,
      rubrics: [
        { rubricCode: 'L1', weight: 1 },
        { rubricCode: 'L2', weight: 100 },
      ],
    });
    expect(storedProgram(server).rubrics.map((r) => r.weight)).toEqual([1, 100]);
  });
});

describe('POST /api/programs/:programCode/actions/update: classification bands', () => {
  // @spec MDATA-BAND-001
  it.each([
    ['three bands', band(85, 75, 65, 0).slice(0, 3)],
    ['five bands', [...band(85, 75, 65, 0), { key: 'critical', minScore: 0 }]],
    ['bands out of order', [band(85, 75, 65, 0)[1], band(85, 75, 65, 0)[0], band(85, 75, 65, 0)[2], band(85, 75, 65, 0)[3]]],
    ['an unknown key', [{ key: 'excellent', minScore: 85 }, ...band(85, 75, 65, 0).slice(1)]],
    ['an empty list', []],
  ])('rejects %s with 422 at classificationBands', async (_label, classificationBands) => {
    const { server, haven } = await start();
    await expectUpdateRejected(server, { baseVersion: haven.version, classificationBands }, { fields: ['classificationBands'] });
    expect(storedProgram(server).classificationBands).toEqual(DEFAULT_BANDS);
  });

  // @spec MDATA-BAND-002
  it.each([
    ['meets_standard above 100', band(101, 75, 65, 0)],
    ['medium equal to meets_standard', band(80, 80, 65, 0)],
    ['high above medium', band(85, 70, 75, 0)],
    ['high of 0', band(85, 75, 0, 0)],
    ['a non-integer minScore', band(84.5, 75, 65, 0)],
  ])('rejects %s with 422 at classificationBands', async (_label, classificationBands) => {
    const { server, haven } = await start();
    await expectUpdateRejected(server, { baseVersion: haven.version, classificationBands }, { fields: ['classificationBands'] });
  });

  // @spec MDATA-BAND-003
  it.each([5, -1, 1])('rejects a critical minScore of %d with 422 at classificationBands', async (critical) => {
    const { server, haven } = await start();
    await expectUpdateRejected(server, { baseVersion: haven.version, classificationBands: band(85, 75, 65, critical) }, { fields: ['classificationBands'] });
  });

  // @spec MDATA-BAND-001, MDATA-BAND-002, MDATA-BAND-003
  it('stores the boundary bands 100, 99, 1, 0 as given', async () => {
    const { server, haven } = await start();
    const bands = band(100, 99, 1, 0);
    await expectUpdated(server, { baseVersion: haven.version, classificationBands: bands });
    expect(storedProgram(server).classificationBands).toEqual(bands);
  });
});

describe('POST /api/programs/:programCode/actions/update: completeness by status', () => {
  // @spec MDATA-PROG-015
  it('refuses an Active program update whose weights total 96 with 422 VALIDATION_FAILED at rubrics', async () => {
    const { server, haven } = await start();
    const error = await expectUpdateRejected(server, {
      baseVersion: haven.version,
      rubrics: [
        { rubricCode: 'L1', weight: 50 },
        { rubricCode: 'L2', weight: 46 },
      ],
    }, { status: 422, code: 'VALIDATION_FAILED', fields: ['rubrics'] });
    expect(error.fields.rubrics).toContain('96');
    expect(storedProgram(server)).toMatchObject({ status: 'active', rubrics: HAVEN_RUBRICS });
  });

  // A completeness failure joins the other failures of the same request: every failing path in one response.
  // @spec MDATA-PROG-007, MDATA-PROG-015, MDATA-ERR-005
  it('answers 422 VALIDATION_FAILED listing name and rubrics when an Active update takes another name and leaves the weights at 96', async () => {
    const { server, haven } = await start();
    const error = await expectUpdateRejected(server, {
      baseVersion: haven.version,
      name: 'other program',
      rubrics: [
        { rubricCode: 'L1', weight: 50 },
        { rubricCode: 'L2', weight: 46 },
      ],
    }, { status: 422, code: 'VALIDATION_FAILED', fields: ['name', 'rubrics'], details: { collection: 'programs', key: 'name' } });
    expect(error.fields.rubrics).toContain('96');
  });

  // @spec MDATA-PROG-015
  it('answers 422 VALIDATION_FAILED listing description and rubrics when an Active update fails a field rule and leaves the weights at 96', async () => {
    const { server, haven } = await start();
    const error = await expectUpdateRejected(server, {
      baseVersion: haven.version,
      description: 'd'.repeat(501),
      rubrics: [
        { rubricCode: 'L1', weight: 50 },
        { rubricCode: 'L2', weight: 46 },
      ],
    }, { status: 422, code: 'VALIDATION_FAILED', fields: ['description', 'rubrics'] });
    expect(error.fields.rubrics).toContain('96');
    expect(storedProgram(server)).toMatchObject({ status: 'active', rubrics: HAVEN_RUBRICS });
  });

  // @spec MDATA-PROG-015
  it('refuses an Active program update that removes every rubric with 422 VALIDATION_FAILED at rubrics', async () => {
    const { server, haven } = await start();
    await expectUpdateRejected(server, { baseVersion: haven.version, rubrics: [] }, { status: 422, code: 'VALIDATION_FAILED', fields: ['rubrics'] });
  });

  // Every failing completeness rule is listed: the weight total and the
  // already-assigned rubric that is no longer Active.
  // @spec MDATA-PROG-015
  it('lists both the weight total and the Inactive assigned rubric when an Active program update fails both', async () => {
    const { server, haven } = await startWithInactiveAssignedRubric({ active: true });
    expect(haven.status).toBe('active');

    const error = await expectUpdateRejected(server, {
      baseVersion: haven.version,
      rubrics: [
        { rubricCode: 'L1', weight: 50 },
        { rubricCode: 'L2', weight: 46 },
      ],
    }, { status: 422, code: 'VALIDATION_FAILED', fields: ['rubrics', 'rubrics.1'] });
    for (const message of Object.values(error.fields)) expect(message.trim().length).toBeGreaterThan(0);
  });

  // @spec MDATA-PROG-015
  it('accepts an Active program update that keeps it complete', async () => {
    const { server, haven } = await start();
    await expectUpdated(server, {
      baseVersion: haven.version,
      rubrics: [
        { rubricCode: 'L2', weight: 45 },
        { rubricCode: 'L3', weight: 55 },
      ],
    });
    expect(storedProgram(server)).toMatchObject({ status: 'active', rubrics: [{ rubricCode: 'L2', weight: 45 }, { rubricCode: 'L3', weight: 55 }] });
  });

  // @spec MDATA-PROG-016
  it('accepts an Inactive program update that leaves the weights at 96, then one that removes every rubric', async () => {
    const { server, haven } = await start({ active: false });
    const rubrics = [
      { rubricCode: 'L1', weight: 50 },
      { rubricCode: 'L2', weight: 46 },
    ];

    const first = await expectUpdated(server, { baseVersion: haven.version, rubrics });
    expect(storedProgram(server)).toMatchObject({ status: 'inactive', rubrics });

    await expectUpdated(server, { baseVersion: first.data.version, rubrics: [] });
    expect(storedProgram(server)).toMatchObject({ status: 'inactive', rubrics: [] });
  });

  // Field rules still apply to an Inactive program.
  // @spec MDATA-PROG-016, MDATA-PROG-012
  it('still refuses a field-rule failure on an Inactive program', async () => {
    const { server, haven } = await start({ active: false });
    await expectUpdateRejected(server, { baseVersion: haven.version, rubrics: [{ rubricCode: 'L1', weight: 0 }] }, { fields: ['rubrics.0.weight'] });
  });
});

describe('POST /api/programs/:programCode/actions/update: audit and configuration change', () => {
  // @spec MDATA-AUDIT-001, MDATA-REV-008
  it('writes one program.updated event listing every changed field with from and to, and the reason', async () => {
    const { server, haven } = await start();
    server.clock.advance(ONE_MINUTE_MS);

    const res = await update(server, {
      baseVersion: haven.version,
      name: 'Haven Navigation',
      // Sent with its stored value: not a changed field.
      description: 'Care navigation pilot.',
      classificationBands: band(90, 80, 70, 0),
      reason: UPDATE_REASON,
    });
    const body = expectActionEnvelope(res, { status: 200, primary: { id: HAVEN, version: haven.version + 1 } });
    expect(body.data).toMatchObject({ updatedAtIso: ONE_MINUTE_LATER_ISO, updatedByUserId: ADMIN.id });

    const events = auditEvents(server, 'program.updated');
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(body.meta.auditEventIds).toEqual([event.id]);
    expect(event).toMatchObject({
      action: 'program.updated',
      entityType: 'program',
      entityId: HAVEN,
      programCode: HAVEN,
      actorUserId: ADMIN.id,
      source: 'user',
      atIso: ONE_MINUTE_LATER_ISO,
      reason: UPDATE_REASON,
    });

    const content = event.changes.filter((c) => c.field !== 'revision').sort((a, b) => a.field.localeCompare(b.field));
    expect(content).toEqual([
      { field: 'classificationBands', from: DEFAULT_BANDS, to: band(90, 80, 70, 0) },
      { field: 'name', from: 'Haven', to: 'Haven Navigation' },
    ]);
    const revisionChange = event.changes.find((c) => c.field === 'revision');
    if (revisionChange) expect(revisionChange).toEqual({ field: 'revision', from: haven.revision, to: haven.revision + 1 });
  });

  // @spec MDATA-REV-008
  it('lists the old and new rubric list for a reweight and leaves the reason null when none is sent', async () => {
    const { server, haven } = await start();
    const rubrics = [
      { rubricCode: 'L1', weight: 70 },
      { rubricCode: 'L2', weight: 30 },
    ];

    await expectUpdated(server, { baseVersion: haven.version, rubrics });

    const [event] = auditEvents(server, 'program.updated');
    expect(event.changes.filter((c) => c.field !== 'revision')).toEqual([{ field: 'rubrics', from: HAVEN_RUBRICS, to: rubrics }]);
    expect(event.reason ?? null).toBeNull();
  });

  // @spec MDATA-AUDIT-001
  it('writes no program.updated event for a refused update', async () => {
    const { server, haven } = await start();
    await expectUpdateRejected(server, { baseVersion: haven.version, name: '' }, { fields: ['name'] });
    expect(auditEvents(server, 'program.updated')).toEqual([]);
  });

  // @spec MDATA-REV-007
  it('serves the new configuration from the draft configuration query right after the update commits', async () => {
    const { server, haven } = await start();
    const before = await server.client.query('programs', 'draftConfig', { programCode: HAVEN });
    expect(before.status).toBe(200);

    const rubrics = [
      { rubricCode: 'L2', weight: 50 },
      { rubricCode: 'L4', weight: 50 },
    ];
    await expectUpdated(server, { baseVersion: haven.version, name: 'Haven Navigation', rubrics, classificationBands: band(90, 80, 70, 0) });

    // Same clock instant: nothing waits for a scheduled activation.
    const after = await server.client.query('programs', 'draftConfig', { programCode: HAVEN });
    expect(after.status).toBe(200);
    expect(after.body.data.configRevision).not.toBe(before.body.data.configRevision);
    expect(after.body.data).toMatchObject({ programCode: HAVEN, programName: 'Haven Navigation', programStatus: 'active', complete: true });
    expect(after.body.data.rubrics.map(({ code, weight }) => ({ code, weight }))).toEqual([
      { code: 'L2', weight: 50 },
      { code: 'L4', weight: 50 },
    ]);
    expect(after.body.data.classificationBands).toEqual(band(90, 80, 70, 0));
    expect(after.body.data.programRevision).toBe(before.body.data.programRevision + 1);
  });

  // @spec MDATA-REV-009
  it('applies the change directly: one commit changing only the program, no SLA record touched, no pending request', async () => {
    const { server, haven } = await start();
    const slaBefore = structuredClone(slaRecords(server));
    const storeRev = server.repo.storeRev();

    const res = await update(server, { baseVersion: haven.version, classificationBands: band(90, 80, 70, 0), reason: UPDATE_REASON });

    expectActionEnvelope(res, {
      status: 200,
      primary: { id: HAVEN, version: haven.version + 1 },
      created: [],
      changed: [{ collection: 'programs', id: HAVEN, version: haven.version + 1 }],
    });
    expect(server.repo.storeRev()).toBe(storeRev + 1);
    expect(storedProgram(server).classificationBands).toEqual(band(90, 80, 70, 0));
    expect(slaRecords(server)).toEqual(slaBefore);
    // The only audit event of the commit is the program's own.
    expect(res.body.meta.auditEventIds).toHaveLength(1);
    expect(auditEvents(server, 'program.updated').map((e) => e.id)).toEqual(res.body.meta.auditEventIds);
  });
});

describe('rubric and flag configuration changes', () => {
  // A rubric and an offered flag change the way a program does: applied at once
  // in one commit, audited with every changed field, and served on the next read.
  // @spec MDATA-REV-007, MDATA-REV-008, MDATA-REV-009
  it('applies a rubric update and a flag update directly, audits every changed field with the reason, and serves them on the next draftConfig read', async () => {
    const { server } = await start();
    const flag = dataOf(
      await server.client.create('flags', {
        code: 'RF-40',
        kind: 'red_flag',
        name: 'Missed callback',
        description: 'The promised callback was not made.',
        severity: 'medium',
        programCodes: [HAVEN],
      }),
      201,
      'Creating RF-40',
    );
    const l1 = server.repo.list('rubrics', {}).find((r) => r.code === 'L1');
    const before = dataOf(await server.client.query('programs', 'draftConfig', { programCode: HAVEN }), 200, 'draftConfig before');
    const slaBefore = structuredClone(slaRecords(server));
    const atBefore = server.clock.nowIso();

    // The rubric: name and category, with a reason.
    let storeRev = server.repo.storeRev();
    const rubricRes = await server.client.action('rubrics', l1.id, 'update', { baseVersion: l1.version, name: 'Greeting and identity', category: 'Opening', reason: UPDATE_REASON });
    const rubricBody = expectActionEnvelope(rubricRes, { status: 200, created: [], changed: [{ collection: 'rubrics', id: l1.id, version: l1.version + 1 }] });
    expect(server.repo.storeRev()).toBe(storeRev + 1);
    expect(rubricBody.meta.auditEventIds).toHaveLength(1);
    const rubricEvent = server.repo.get('auditEvents', rubricBody.meta.auditEventIds[0]);
    expect(rubricEvent).toMatchObject({ action: 'rubric.updated', entityId: l1.id, reason: UPDATE_REASON });
    expect(rubricEvent.changes.filter((c) => c.field !== 'revision').sort((a, b) => a.field.localeCompare(b.field))).toEqual([
      { field: 'category', from: null, to: 'Opening' },
      { field: 'name', from: 'Test Rubric 1', to: 'Greeting and identity' },
    ]);

    // The flag: severity and programCodes, with a reason.
    storeRev = server.repo.storeRev();
    const flagRes = await server.client.action('flags', flag.id, 'update', { baseVersion: flag.version, severity: 'high', programCodes: [HAVEN, OTHER], reason: UPDATE_REASON });
    const flagBody = expectActionEnvelope(flagRes, { status: 200, created: [], changed: [{ collection: 'flags', id: flag.id, version: flag.version + 1 }] });
    expect(server.repo.storeRev()).toBe(storeRev + 1);
    expect(flagBody.meta.auditEventIds).toHaveLength(1);
    const flagEvent = server.repo.get('auditEvents', flagBody.meta.auditEventIds[0]);
    expect(flagEvent).toMatchObject({ action: 'flag.updated', entityId: flag.id, reason: UPDATE_REASON });
    expect(flagEvent.changes.filter((c) => c.field !== 'revision').sort((a, b) => a.field.localeCompare(b.field))).toEqual([
      { field: 'programCodes', from: [HAVEN], to: [HAVEN, OTHER] },
      { field: 'severity', from: 'medium', to: 'high' },
    ]);

    // No SLA record touched, and nothing waits for a scheduled activation: same clock instant.
    expect(slaRecords(server)).toEqual(slaBefore);
    expect(server.clock.nowIso()).toBe(atBefore);
    const after = dataOf(await server.client.query('programs', 'draftConfig', { programCode: HAVEN }), 200, 'draftConfig after');
    expect(after.rubrics.find((r) => r.code === 'L1')).toMatchObject({ name: 'Greeting and identity', revision: 2 });
    expect(after.offeredFlags.find((f) => f.code === 'RF-40')).toMatchObject({ severity: 'high' });
    expect(after.configRevision).not.toBe(before.configRevision);
  });
});
