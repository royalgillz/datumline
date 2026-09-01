// @vitest-environment node
//
// API tests for POST /api/programs (sub-slice 2c): the program create with
// SLA initialization in the same transaction, its field rules, uniqueness
// ranked last in business validation, and its audit events.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Data Model, Program: `id` is the trimmed, upper-cased program code (2 to
//     16 upper-case letters and digits, immutable, unique forever); `name` 1 to
//     80 characters, unique case-insensitively; `description` at most 500;
//     `rubrics` an ordered `[{ rubricCode, weight }]` with no duplicate codes,
//     each code naming an Active, non-deleted rubric, each weight an integer
//     from 1 to 100; `classificationBands` exactly four `{ key, minScore }`
//     bands in the order meets_standard, medium, high, critical with
//     `100 >= meets_standard > medium > high > 0` and critical 0, default 85,
//     75, 65, 0, never labels or colors; `encounterTypes` `[{ id, label,
//     status }]`, `ENT-<ULID>`, label 1 to 60 characters, unique
//     case-insensitively after collapsing whitespace, at most 50 entries;
//   - Rubric (library entry): weight is never stored on the rubric;
//   - Lifecycles, Program lifecycle: created `inactive`; one transaction that
//     inserts the program and calls SLA's program initialization with the
//     requested timezone (default America/New_York);
//   - Write Actions and Errors: the create body; `timezone` outside SLA's
//     supported zones is `422 VALIDATION_FAILED` on `timezone` before SLA
//     initialization runs; `409 DUPLICATE_KEY` only when uniqueness is the sole
//     failure, otherwise `422` listing every path with the uniqueness
//     `details`; audit `program.created`;
// docs/intent/sla/sla-design.md (Program Business Calendar, Allowances and
// Alert Thresholds, Breach Category Governance, Interfaces: Server functions,
// `initializeProgramSla`); and docs/intent/data-platform/data-platform-design.md
// (Record envelope, ID formats, Error envelope, Endpoint style: `201` with
// `Location`, `effects`, `meta.auditEventIds`; Module contracts: natural keys
// are checked at commit and a broken one is `500 INTEGRITY_VIOLATION` with
// `details.invariant`, nothing written).
//
// The server runs in-process with the real IAM, MDATA and SLA components, a
// manual clock at 2026-10-05T14:00:00.000Z and a signed-in Administrator
// (startMasterDataServer). Rubrics L1 to L4 (Active), L5 (Inactive) and L6
// (Active, soft-deleted) are stored at startup.
//
// Assumptions where no design fixes the detail: `details.key` of a uniqueness
// failure names the request field (`programCode`, `name`), as DATA's fixture
// tests use the field name; a program created without `rubrics` or
// `encounterTypes` stores empty lists. The `returnReasons` field of the create
// (sub-slice 2c addendum) is exercised in program-return-reasons.test.js.
//
// Test data only: every name below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import { MDATA_START_ISO, startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const COMMIT_ISO = MDATA_START_ISO;
const SEEDED_ISO = '2026-09-01T12:00:00.000Z';

const CAL_RE = /^CAL-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const SLC_RE = /^SLC-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const BRC_RE = /^BRC-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const ENT_RE = /^ENT-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const DEFAULT_BANDS = Object.freeze([
  { key: 'meets_standard', minScore: 85 },
  { key: 'medium', minScore: 75 },
  { key: 'high', minScore: 65 },
  { key: 'critical', minScore: 0 },
]);

const DEFAULT_ALLOWANCES = Object.freeze({
  qas_submission: 9,
  qas_rework: 9,
  qa_lead_review: { critical: 2, high: 9, medium: 18, meets_standard: 18 },
  ops_coaching: 9,
  qa_lead_verification: 9,
});

// 2027-12-31 is the observed day of Saturday 2028-01-01, listed in the 2027
// list (SLA design, Holidays; SLA-CAL-018).
const FEDERAL_DATES = [
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-05-25', '2026-06-19', '2026-07-03',
  '2026-09-07', '2026-10-12', '2026-11-11', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-05-31', '2027-06-18', '2027-07-05',
  '2027-09-06', '2027-10-11', '2027-11-11', '2027-11-25', '2027-12-24', '2027-12-31',
];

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

const SEEDED_RUBRICS = Object.freeze([
  storedRubric(1),
  storedRubric(2),
  storedRubric(3),
  storedRubric(4),
  storedRubric(5, { status: 'inactive' }),
  storedRubric(6, { deleted: { atIso: SEEDED_ISO, byUserId: ADMIN.id, reason: 'Created by mistake during testing.' } }),
]);

afterEach(async () => {
  await closeAllTestServers();
});

function start(opts = {}) {
  return startMasterDataServer({ collections: { rubrics: SEEDED_RUBRICS, ...(opts.collections ?? {}) } });
}

function createProgram(server, body) {
  return server.client.create('programs', body);
}

function forProgram(server, collection, programCode) {
  return server.records(collection).filter((r) => r.programCode === programCode);
}

function sortedKeys(obj) {
  return Object.keys(obj).sort();
}

/** Asserts that a failed create wrote nothing: same storeRev, no program, no SLA record, no audit event. */
function expectNothingWritten(server, storeRevBefore, auditCountBefore, programCode = 'HAVEN') {
  expect(server.repo.storeRev()).toBe(storeRevBefore);
  expect(server.repo.get('programs', programCode)).toBeFalsy();
  expect(forProgram(server, 'programSlaConfigs', programCode)).toEqual([]);
  expect(forProgram(server, 'breachCategories', programCode)).toEqual([]);
  expect(server.auditEvents()).toHaveLength(auditCountBefore);
}

async function expectRejected(server, body, { status = 422, code = 'VALIDATION_FAILED', fields, details } = {}) {
  const storeRev = server.repo.storeRev();
  const audits = server.auditEvents().length;
  const programs = server.records('programs').length;
  const res = await createProgram(server, body);
  const error = expectErrorEnvelope(res, { status, code, fields, details });
  expect(server.repo.storeRev()).toBe(storeRev);
  expect(server.auditEvents()).toHaveLength(audits);
  expect(server.records('programs')).toHaveLength(programs);
  return error;
}

async function expectCreated(server, body) {
  const res = await createProgram(server, body);
  expectActionEnvelope(res, { status: 201 });
  return res.body.data;
}

describe('POST /api/programs: the program record', () => {
  // @spec MDATA-PROG-001, MDATA-PROG-003, DATA-ID-008, MDATA-PLIFE-001, MDATA-WRITE-007
  it("creates { programCode: ' haven ', name: 'Haven' } as HAVEN, inactive, revision 1, with no deleted field", async () => {
    const server = await start();
    const res = await createProgram(server, { programCode: ' haven ', name: 'Haven' });

    const body = expectActionEnvelope(res, { status: 201, primary: { id: 'HAVEN', version: 1 } });
    expect(res.headers.location).toMatch(/\/api\/programs\/HAVEN$/);
    expect(body.data.name).toBe('Haven');
    expect(body.data.status).toBe('inactive');
    expect(body.data.revision).toBe(1);
    expect('deleted' in body.data).toBe(false);

    const stored = server.repo.get('programs', 'HAVEN');
    expect(stored.id).toBe('HAVEN');
    expect(stored.version).toBe(1);
    expect(stored.status).toBe('inactive');
    expect(stored.revision).toBe(1);
    expect(stored.createdAtIso).toBe(COMMIT_ISO);
    expect(stored.createdByUserId).toBe(ADMIN.id);
    expect('deleted' in stored).toBe(false);
    expect(stored.rubrics).toEqual([]);
    expect(stored.encounterTypes).toEqual([]);
    expect(server.repo.get('programs', ' haven ')).toBeFalsy();
    expect(server.repo.get('programs', 'haven')).toBeFalsy();
    expect(server.records('programs').map((p) => p.id)).toEqual(['HAVEN']);
  });

  // @spec MDATA-BAND-004, MDATA-BAND-007
  it('stores the default bands 85, 75, 65, 0 as { key, minScore } only when none are given', async () => {
    const server = await start();
    const data = await expectCreated(server, { programCode: 'HAVEN', name: 'Haven' });

    expect(data.classificationBands).toEqual(DEFAULT_BANDS);
    const stored = server.repo.get('programs', 'HAVEN');
    expect(stored.classificationBands).toEqual(DEFAULT_BANDS);
    for (const band of stored.classificationBands) expect(sortedKeys(band)).toEqual(['key', 'minScore']);
  });

  // @spec MDATA-BAND-007, MDATA-BAND-001, MDATA-BAND-002, MDATA-BAND-003
  it('stores valid custom bands exactly as { key, minScore }', async () => {
    const server = await start();
    const bands = [
      { key: 'meets_standard', minScore: 100 },
      { key: 'medium', minScore: 80 },
      { key: 'high', minScore: 1 },
      { key: 'critical', minScore: 0 },
    ];
    await expectCreated(server, { programCode: 'HAVEN', name: 'Haven', classificationBands: bands });

    const stored = server.repo.get('programs', 'HAVEN');
    expect(stored.classificationBands).toEqual(bands);
    for (const band of stored.classificationBands) expect(sortedKeys(band)).toEqual(['key', 'minScore']);
  });

  // A band carrying anything beyond key and minScore is refused, so a client
  // can never get a label, color or tone stored on a program.
  // @spec MDATA-BAND-007
  it.each([
    ['a label', { label: 'Meets standard' }],
    ['a color', { color: '#2E7D32' }],
    ['a tone', { tone: 'success' }],
  ])('rejects bands where one band carries %s with 422 at classificationBands and writes nothing', async (_name, extra) => {
    const server = await start();
    const storeRev = server.repo.storeRev();
    const audits = server.auditEvents().length;
    const classificationBands = DEFAULT_BANDS.map((band) => (band.key === 'high' ? { ...band, ...extra } : { ...band }));

    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', classificationBands }, { status: 422, code: 'VALIDATION_FAILED', fields: ['classificationBands'] });

    expectNothingWritten(server, storeRev, audits);
  });

  // @spec MDATA-REC-009, MDATA-PROG-002
  it.each([
    ['HAVEN\n', 'a trailing line feed'],
    ['LU\r\nCID', 'an inner CRLF'],
    ['\nHAVEN', 'a leading line feed'],
  ])('rejects programCode %j (%s) with 422 at programCode, never trimming the line break away', async (programCode) => {
    const server = await start();
    const storeRev = server.repo.storeRev();
    const audits = server.auditEvents().length;

    await expectRejected(server, { programCode, name: 'Haven' }, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] });

    expectNothingWritten(server, storeRev, audits);
    expect(server.records('programs')).toEqual([]);
  });

  // @spec MDATA-PROG-005
  it('keeps the stored id: HAVEN stays HAVEN at version 1 after a duplicate create with the same code', async () => {
    const server = await start();
    await expectCreated(server, { programCode: 'HAVEN', name: 'Haven' });
    await expectRejected(server, { programCode: 'haven', name: 'Haven Renamed' }, { status: 409, code: 'DUPLICATE_KEY', fields: ['programCode'] });

    const stored = server.repo.get('programs', 'HAVEN');
    expect(stored.id).toBe('HAVEN');
    expect(stored.version).toBe(1);
    expect(stored.name).toBe('Haven');
    expect(server.records('programs')).toHaveLength(1);
  });

  // @spec MDATA-AUDIT-001
  it('writes program.created with the actor in the same commit', async () => {
    const server = await start();
    const res = await createProgram(server, { programCode: 'HAVEN', name: 'Haven' });
    expectActionEnvelope(res, { status: 201 });

    const created = server.auditEvents().filter((e) => e.action === 'program.created');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      action: 'program.created',
      entityType: 'program',
      entityId: 'HAVEN',
      programCode: 'HAVEN',
      actorUserId: ADMIN.id,
      atIso: COMMIT_ISO,
    });
    expect(res.body.meta.auditEventIds).toContain(created[0].id);
  });

  // Every field the create sets is listed from null, the program code (the
  // program's id) included; envelope stamps are not.
  // @spec MDATA-AUDIT-007, MDATA-AUDIT-001
  it('lists every stored content field of the new program in program.created changes, from null', async () => {
    const server = await start();
    const res = await createProgram(server, {
      programCode: ' haven ',
      name: 'Haven',
      description: 'Care navigation pilot.',
      rubrics: [{ rubricCode: 'L1', weight: 100 }],
      encounterTypes: [{ label: 'Inbound call' }],
    });
    expectActionEnvelope(res, { status: 201 });
    const stored = server.repo.get('programs', 'HAVEN');

    const [event] = server.auditEvents().filter((e) => e.action === 'program.created');
    expect(event.changes).toEqual([
      { field: 'id', from: null, to: 'HAVEN' },
      { field: 'name', from: null, to: 'Haven' },
      { field: 'description', from: null, to: 'Care navigation pilot.' },
      { field: 'rubrics', from: null, to: [{ rubricCode: 'L1', weight: 100 }] },
      { field: 'classificationBands', from: null, to: DEFAULT_BANDS },
      { field: 'encounterTypes', from: null, to: stored.encounterTypes },
      { field: 'returnReasons', from: null, to: stored.returnReasons },
      { field: 'status', from: null, to: 'inactive' },
      { field: 'revision', from: null, to: 1 },
    ]);
    // Every content field of the stored record appears exactly once.
    const envelope = new Set(['version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId']);
    expect(event.changes.map((c) => c.field).sort()).toEqual(Object.keys(stored).filter((k) => !envelope.has(k)).sort());
  });

  // @spec MDATA-WRITE-007
  it('accepts every create field: programCode, name, description, timezone, rubrics, classificationBands, encounterTypes', async () => {
    const server = await start();
    const bands = [
      { key: 'meets_standard', minScore: 90 },
      { key: 'medium', minScore: 80 },
      { key: 'high', minScore: 70 },
      { key: 'critical', minScore: 0 },
    ];
    const data = await expectCreated(server, {
      programCode: 'HAVEN',
      name: 'Haven',
      description: 'Care navigation calls for the Haven test program.',
      timezone: 'America/Denver',
      rubrics: [
        { rubricCode: 'L1', weight: 60 },
        { rubricCode: 'L2', weight: 40 },
      ],
      classificationBands: bands,
      encounterTypes: [{ label: 'Inbound call' }],
    });

    expect(data.id).toBe('HAVEN');
    expect(data.description).toBe('Care navigation calls for the Haven test program.');
    expect(data.rubrics).toEqual([
      { rubricCode: 'L1', weight: 60 },
      { rubricCode: 'L2', weight: 40 },
    ]);
    expect(data.classificationBands).toEqual(bands);
    expect(data.encounterTypes.map((e) => e.label)).toEqual(['Inbound call']);
    expect(forProgram(server, 'programCalendars', 'HAVEN')[0].timezone).toBe('America/Denver');
  });

  // @spec MDATA-WRITE-007
  it('rejects a field outside the create body and an envelope field with 422 at their paths', async () => {
    const server = await start();
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', status: 'active' }, { fields: ['status'] });
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', id: 'HAVEN' }, { fields: ['id'] });
  });
});

describe('POST /api/programs: SLA initialization in the same transaction', () => {
  // @spec MDATA-PLIFE-002, SLA-INIT-001, SLA-INIT-002, SLA-CAL-001, SLA-CAL-010, SLA-CAL-011, MDATA-PLIFE-003
  it('creates one CAL-<ULID> calendar: revision 1, America/New_York, 09:00 to 18:00, mon to fri, 2026 and 2027 federal holidays', async () => {
    const server = await start();
    const res = await createProgram(server, { programCode: ' haven ', name: 'Haven' });
    expectActionEnvelope(res, { status: 201 });

    const calendars = forProgram(server, 'programCalendars', 'HAVEN');
    expect(calendars).toHaveLength(1);
    const calendar = calendars[0];
    expect(calendar.id).toMatch(CAL_RE);
    expect(calendar.version).toBe(1);
    expect(calendar.revision).toBe(1);
    expect(calendar.timezone).toBe('America/New_York');
    expect(calendar.businessStartLocal).toBe('09:00');
    expect(calendar.businessEndLocal).toBe('18:00');
    expect(calendar.workingDays).toEqual(['mon', 'tue', 'wed', 'thu', 'fri']);
    expect(calendar.holidaysCoveredThroughDate).toBe('2027-12-31');
    const dates = calendar.holidays.map((h) => h.holidayDate);
    for (const date of FEDERAL_DATES) expect(dates).toContain(date);
    expect(dates.every((d) => d >= '2026-01-01' && d <= '2027-12-31')).toBe(true);
    expect(calendar.effectiveFromIso).toBe(COMMIT_ISO);
    expect(calendar.createdAtIso).toBe(COMMIT_ISO);
    expect(calendar.activatedByRequestId).toBeNull();
    expect(sortedKeys(calendar)).toEqual(
      [
        'activatedByRequestId', 'businessEndLocal', 'businessStartLocal', 'createdAtIso', 'createdByUserId',
        'effectiveFromIso', 'holidays', 'holidaysCoveredThroughDate', 'id', 'programCode', 'revision',
        'timezone', 'updatedAtIso', 'updatedByUserId', 'version', 'workingDays',
      ].sort(),
    );

    const created = res.body.effects.created;
    expect(created).toContainEqual({ collection: 'programs', id: 'HAVEN', version: 1 });
    expect(created).toContainEqual({ collection: 'programCalendars', id: calendar.id, version: 1 });
  });

  // @spec SLA-INIT-003, SLA-ALLOW-001, MDATA-PLIFE-002
  it('creates one SLC-<ULID> configuration: revision 1, default allowances and alert policy, breachCategoriesRevision 1', async () => {
    const server = await start();
    const res = await createProgram(server, { programCode: 'HAVEN', name: 'Haven' });
    expectActionEnvelope(res, { status: 201 });

    const configs = forProgram(server, 'programSlaConfigs', 'HAVEN');
    expect(configs).toHaveLength(1);
    const config = configs[0];
    expect(config.id).toMatch(SLC_RE);
    expect(config.version).toBe(1);
    expect(config.revision).toBe(1);
    expect(config.allowancesBusinessHours).toEqual(DEFAULT_ALLOWANCES);
    expect(config.alertPolicy).toEqual({ dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null });
    expect(config.breachCategoriesRevision).toBe(1);
    expect(config.effectiveFromIso).toBe(COMMIT_ISO);
    expect(res.body.effects.created).toContainEqual({ collection: 'programSlaConfigs', id: config.id, version: 1 });
  });

  // @spec SLA-INIT-004, MDATA-PLIFE-002
  it('creates the breach categories Workload 1, Awaiting information 2, System issue 3 (standard, active) and Other 4 (other)', async () => {
    const server = await start();
    const res = await createProgram(server, { programCode: 'HAVEN', name: 'Haven' });
    expectActionEnvelope(res, { status: 201 });

    const categories = forProgram(server, 'breachCategories', 'HAVEN').sort((a, b) => a.order - b.order);
    expect(categories.map(({ label, order, kind, active }) => ({ label, order, kind, active }))).toEqual([
      { label: 'Workload', order: 1, kind: 'standard', active: true },
      { label: 'Awaiting information', order: 2, kind: 'standard', active: true },
      { label: 'System issue', order: 3, kind: 'standard', active: true },
      { label: 'Other', order: 4, kind: 'other', active: true },
    ]);
    for (const category of categories) expect(category.id).toMatch(BRC_RE);
    expect(res.body.effects.created.filter((r) => r.collection === 'breachCategories')).toHaveLength(4);
  });

  // @spec SLA-INIT-005, MDATA-AUDIT-001
  it('writes program.created, program_calendar.revised and program_sla_config.revised with the actor in one commit', async () => {
    const server = await start();
    const storeRev = server.repo.storeRev();
    const res = await createProgram(server, { programCode: 'HAVEN', name: 'Haven' });
    expectActionEnvelope(res, { status: 201 });

    expect(server.repo.storeRev()).toBe(storeRev + 1);
    expect(res.body.meta.storeRev).toBe(storeRev + 1);
    const [calendar] = forProgram(server, 'programCalendars', 'HAVEN');
    const [config] = forProgram(server, 'programSlaConfigs', 'HAVEN');
    const events = server.auditEvents();
    const expected = [
      { action: 'program.created', entityType: 'program', entityId: 'HAVEN' },
      { action: 'program_calendar.revised', entityType: 'program_calendar', entityId: calendar.id },
      { action: 'program_sla_config.revised', entityType: 'program_sla_config', entityId: config.id },
    ];
    for (const want of expected) {
      const matching = events.filter((e) => e.action === want.action);
      expect(matching).toHaveLength(1);
      expect(matching[0]).toMatchObject({ ...want, programCode: 'HAVEN', actorUserId: ADMIN.id, atIso: COMMIT_ISO });
      expect(res.body.meta.auditEventIds).toContain(matching[0].id);
    }
  });

  // @spec MDATA-PLIFE-003
  it("passes timezone 'America/Chicago' through to the program calendar", async () => {
    const server = await start();
    await expectCreated(server, { programCode: 'HAVEN', name: 'Haven', timezone: 'America/Chicago' });

    const calendars = forProgram(server, 'programCalendars', 'HAVEN');
    expect(calendars).toHaveLength(1);
    expect(calendars[0].timezone).toBe('America/Chicago');
    expect(calendars[0].businessStartLocal).toBe('09:00');
    expect(calendars[0].businessEndLocal).toBe('18:00');
  });

  // @spec MDATA-PLIFE-023
  it("rejects timezone 'Europe/London' with 422 at timezone and writes nothing", async () => {
    const server = await start();
    const storeRev = server.repo.storeRev();
    const audits = server.auditEvents().length;

    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', timezone: 'Europe/London' }, { fields: ['timezone'] });

    expectNothingWritten(server, storeRev, audits);
    expect(forProgram(server, 'programCalendars', 'HAVEN')).toEqual([]);
  });

  // @spec SLA-INIT-006, MDATA-PLIFE-004, SLA-CAL-001, SLA-ALLOW-001
  it('fails at the programCalendars natural key when an orphan HAVEN calendar exists, writing no program, configuration or audit event', async () => {
    const orphan = {
      id: `CAL-${testUlid(901, Date.parse(SEEDED_ISO))}`,
      version: 1,
      createdAtIso: SEEDED_ISO,
      createdByUserId: null,
      updatedAtIso: SEEDED_ISO,
      updatedByUserId: null,
      programCode: 'HAVEN',
      revision: 1,
      timezone: 'America/New_York',
      businessStartLocal: '09:00',
      businessEndLocal: '18:00',
      workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
      holidays: [],
      holidaysCoveredThroughDate: '2027-12-31',
      effectiveFromIso: SEEDED_ISO,
      activatedByRequestId: null,
    };
    const server = await start({ collections: { programCalendars: [orphan] } });
    const storeRev = server.repo.storeRev();
    const audits = server.auditEvents().length;

    const res = await createProgram(server, { programCode: 'HAVEN', name: 'Haven' });
    expectErrorEnvelope(res, {
      status: 500,
      code: 'INTEGRITY_VIOLATION',
      details: { invariant: 'unique_key', collection: 'programCalendars' },
    });

    expectNothingWritten(server, storeRev, audits);
    expect(server.records('programCalendars')).toEqual([orphan]);
    expect(server.auditEvents().filter((e) => e.action === 'program.created')).toEqual([]);
  });
});

describe('POST /api/programs: program code rules', () => {
  // @spec MDATA-PROG-002, DATA-ID-009
  it.each([
    ['A', 'one character'],
    ['ABCDEFGHIJKLMNOPQ', '17 characters'],
    ['HA-VEN', 'a hyphen'],
  ])('rejects programCode %j (%s) with 422 at programCode and writes nothing', async (programCode) => {
    const server = await start();
    const storeRev = server.repo.storeRev();
    const audits = server.auditEvents().length;

    await expectRejected(server, { programCode, name: 'Haven' }, { fields: ['programCode'] });

    expectNothingWritten(server, storeRev, audits, programCode.toUpperCase());
    expect(server.records('programs')).toEqual([]);
    expect(server.records('programCalendars')).toEqual([]);
  });

  // @spec MDATA-PROG-002, MDATA-PROG-001, DATA-ID-008
  it("accepts the bounds: ' ab ' becomes AB and a 16-character code is kept", async () => {
    const server = await start();
    const two = await expectCreated(server, { programCode: ' ab ', name: 'Two Letters' });
    const sixteen = await expectCreated(server, { programCode: 'ABCDEFGHIJKLMNO1', name: 'Sixteen Characters' });

    expect(two.id).toBe('AB');
    expect(sixteen.id).toBe('ABCDEFGHIJKLMNO1');
    expect(server.records('programs').map((p) => p.id).sort()).toEqual(['AB', 'ABCDEFGHIJKLMNO1']);
  });

  // @spec MDATA-PROG-004, DATA-ID-010, MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY on programCode when the code is taken and nothing else fails', async () => {
    const server = await start();
    await expectCreated(server, { programCode: 'HAVEN', name: 'Haven' });

    await expectRejected(server, { programCode: ' haven ', name: 'Haven Second' }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['programCode'],
      details: { collection: 'programs', key: 'programCode' },
    });
    expect(forProgram(server, 'programCalendars', 'HAVEN')).toHaveLength(1);
    expect(forProgram(server, 'programSlaConfigs', 'HAVEN')).toHaveLength(1);
  });

  // @spec MDATA-PROG-004, DATA-ID-010, MDATA-PROG-006
  it('answers 422 VALIDATION_FAILED listing programCode and name when the code is taken and the name is too long', async () => {
    const server = await start();
    await expectCreated(server, { programCode: 'HAVEN', name: 'Haven' });

    await expectRejected(server, { programCode: 'HAVEN', name: 'N'.repeat(81) }, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['name', 'programCode'],
      details: { collection: 'programs', key: 'programCode' },
    });
  });
});

describe('POST /api/programs: name and description', () => {
  // @spec MDATA-PROG-006
  it.each([
    ['', 'empty'],
    ['   ', 'blank after trimming'],
    ['N'.repeat(81), '81 characters'],
  ])('rejects name %j (%s) with 422 at name', async (name) => {
    const server = await start();
    await expectRejected(server, { programCode: 'HAVEN', name }, { fields: ['name'] });
  });

  // @spec MDATA-PROG-006
  it('accepts names of 1 and 80 characters', async () => {
    const server = await start();
    const one = await expectCreated(server, { programCode: 'ONE', name: 'L' });
    const eighty = await expectCreated(server, { programCode: 'EIGHTY', name: 'N'.repeat(80) });

    expect(one.name).toBe('L');
    expect(eighty.name).toBe('N'.repeat(80));
  });

  // @spec MDATA-PROG-007, MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY on name when another program has the same name in another case', async () => {
    const server = await start();
    await expectCreated(server, { programCode: 'HAVEN', name: 'Haven' });

    await expectRejected(server, { programCode: 'OTHER', name: 'HAVEN' }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['name'],
      details: { collection: 'programs', key: 'name' },
    });
    expect(server.repo.get('programs', 'OTHER')).toBeFalsy();
    expect(forProgram(server, 'programCalendars', 'OTHER')).toEqual([]);
  });

  // @spec MDATA-PROG-007, MDATA-ERR-005
  it('answers 422 VALIDATION_FAILED listing description and name when the name is taken in another case and the description is too long', async () => {
    const server = await start();
    await expectCreated(server, { programCode: 'HAVEN', name: 'Haven' });

    await expectRejected(server, { programCode: 'OTHER', name: 'HAVEN', description: 'd'.repeat(501) }, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['description', 'name'],
      details: { collection: 'programs', key: 'name' },
    });
    expect(server.repo.get('programs', 'OTHER')).toBeFalsy();
    expect(forProgram(server, 'programCalendars', 'OTHER')).toEqual([]);
  });

  // @spec MDATA-PROG-008
  it('rejects a description of 501 characters with 422 at description and accepts 500', async () => {
    const server = await start();
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', description: 'd'.repeat(501) }, { fields: ['description'] });

    const data = await expectCreated(server, { programCode: 'HAVEN', name: 'Haven', description: 'd'.repeat(500) });
    expect(data.description).toBe('d'.repeat(500));
  });
});

describe('POST /api/programs: rubric assignment', () => {
  // @spec MDATA-PROG-009
  it('keeps the rubrics in the order given as { rubricCode, weight }', async () => {
    const server = await start();
    const rubrics = [
      { rubricCode: 'L3', weight: 40 },
      { rubricCode: 'L1', weight: 35 },
      { rubricCode: 'L2', weight: 25 },
    ];
    const data = await expectCreated(server, { programCode: 'HAVEN', name: 'Haven', rubrics });

    expect(data.rubrics).toEqual(rubrics);
    const stored = server.repo.get('programs', 'HAVEN');
    expect(stored.rubrics).toEqual(rubrics);
    for (const entry of stored.rubrics) expect(sortedKeys(entry)).toEqual(['rubricCode', 'weight']);
  });

  // @spec MDATA-PROG-010
  it('rejects a repeated rubricCode with 422 at rubrics.1.rubricCode', async () => {
    const server = await start();
    await expectRejected(server, {
      programCode: 'HAVEN',
      name: 'Haven',
      rubrics: [
        { rubricCode: 'L1', weight: 50 },
        { rubricCode: 'L1', weight: 50 },
      ],
    }, { fields: ['rubrics.1.rubricCode'] });
  });

  // @spec MDATA-PROG-011
  it('rejects an inactive, an unknown and a soft-deleted rubric with 422 at each entry path', async () => {
    const server = await start();
    await expectRejected(server, {
      programCode: 'HAVEN',
      name: 'Haven',
      rubrics: [
        { rubricCode: 'L1', weight: 25 },
        { rubricCode: 'L5', weight: 25 },
        { rubricCode: 'L99', weight: 25 },
        { rubricCode: 'L6', weight: 25 },
      ],
    }, { fields: ['rubrics.1.rubricCode', 'rubrics.2.rubricCode', 'rubrics.3.rubricCode'] });
  });

  // @spec MDATA-PROG-012
  it('rejects weights 0, 101 and 2.5 with 422 at each weight path', async () => {
    const server = await start();
    await expectRejected(server, {
      programCode: 'HAVEN',
      name: 'Haven',
      rubrics: [
        { rubricCode: 'L1', weight: 0 },
        { rubricCode: 'L2', weight: 101 },
        { rubricCode: 'L3', weight: 2.5 },
      ],
    }, { fields: ['rubrics.0.weight', 'rubrics.1.weight', 'rubrics.2.weight'] });
  });

  // @spec MDATA-PROG-012
  it('accepts weights 1 and 100 (an Inactive program may be incomplete)', async () => {
    const server = await start();
    const data = await expectCreated(server, {
      programCode: 'HAVEN',
      name: 'Haven',
      rubrics: [
        { rubricCode: 'L1', weight: 1 },
        { rubricCode: 'L2', weight: 100 },
      ],
    });
    expect(data.rubrics.map((r) => r.weight)).toEqual([1, 100]);
  });

  // @spec MDATA-PROG-013
  it('stores the weight only on the program: the rubric records stay unchanged and carry no weight', async () => {
    const server = await start();
    await expectCreated(server, {
      programCode: 'HAVEN',
      name: 'Haven',
      rubrics: [
        { rubricCode: 'L1', weight: 70 },
        { rubricCode: 'L2', weight: 30 },
      ],
    });

    const rubrics = server.records('rubrics');
    for (const seeded of SEEDED_RUBRICS) {
      const stored = rubrics.find((r) => r.id === seeded.id);
      expect(stored).toEqual(seeded);
      expect('weight' in stored).toBe(false);
    }
    expect(server.repo.get('programs', 'HAVEN').rubrics).toEqual([
      { rubricCode: 'L1', weight: 70 },
      { rubricCode: 'L2', weight: 30 },
    ]);
  });
});

describe('POST /api/programs: classification bands', () => {
  const band = (meets, medium, high, critical) => [
    { key: 'meets_standard', minScore: meets },
    { key: 'medium', minScore: medium },
    { key: 'high', minScore: high },
    { key: 'critical', minScore: critical },
  ];

  // @spec MDATA-BAND-001
  it.each([
    ['three bands', band(85, 75, 65, 0).slice(0, 3)],
    ['five bands', [...band(85, 75, 65, 0), { key: 'critical', minScore: 0 }]],
    ['bands out of order', [band(85, 75, 65, 0)[1], band(85, 75, 65, 0)[0], band(85, 75, 65, 0)[2], band(85, 75, 65, 0)[3]]],
  ])('rejects %s with 422 at classificationBands', async (_label, classificationBands) => {
    const server = await start();
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', classificationBands }, { fields: ['classificationBands'] });
  });

  // @spec MDATA-BAND-002
  it.each([
    ['meets_standard above 100', band(101, 75, 65, 0)],
    ['medium equal to meets_standard', band(80, 80, 65, 0)],
    ['high above medium', band(85, 70, 75, 0)],
    ['high of 0', band(85, 75, 0, 0)],
    ['a non-integer minScore', band(84.5, 75, 65, 0)],
  ])('rejects %s with 422 at classificationBands', async (_label, classificationBands) => {
    const server = await start();
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', classificationBands }, { fields: ['classificationBands'] });
  });

  // @spec MDATA-BAND-003
  it('rejects a critical minScore of 5 with 422 at classificationBands', async () => {
    const server = await start();
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', classificationBands: band(85, 75, 65, 5) }, { fields: ['classificationBands'] });
  });
});

describe('POST /api/programs: encounter types', () => {
  // @spec MDATA-PLIFE-005
  it('creates one ENT-<ULID> entry per label, in order, each active', async () => {
    const server = await start();
    const data = await expectCreated(server, {
      programCode: 'HAVEN',
      name: 'Haven',
      encounterTypes: [{ label: 'Inbound call' }, { label: 'Outbound call' }, { label: 'Follow-up call' }],
    });

    const stored = server.repo.get('programs', 'HAVEN').encounterTypes;
    expect(stored.map(({ label, status }) => ({ label, status }))).toEqual([
      { label: 'Inbound call', status: 'active' },
      { label: 'Outbound call', status: 'active' },
      { label: 'Follow-up call', status: 'active' },
    ]);
    for (const entry of stored) {
      expect(entry.id).toMatch(ENT_RE);
      expect(sortedKeys(entry)).toEqual(['id', 'label', 'status']);
    }
    expect(new Set(stored.map((e) => e.id)).size).toBe(3);
    expect(data.encounterTypes).toEqual(stored);
  });

  // @spec MDATA-ENC-002
  it('rejects a 61-character label and an empty label with 422 at the label path, and accepts 60 characters', async () => {
    const server = await start();
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', encounterTypes: [{ label: 'Inbound call' }, { label: 'E'.repeat(61) }] }, {
      fields: ['encounterTypes.1.label'],
    });
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', encounterTypes: [{ label: '' }] }, { fields: ['encounterTypes.0.label'] });

    const data = await expectCreated(server, { programCode: 'HAVEN', name: 'Haven', encounterTypes: [{ label: 'E'.repeat(60) }] });
    expect(data.encounterTypes[0].label).toBe('E'.repeat(60));
  });

  // @spec MDATA-ENC-003, MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY at encounterTypes.1.label for a label equal after trimming, case folding and collapsing whitespace', async () => {
    const server = await start();
    await expectRejected(server, {
      programCode: 'HAVEN',
      name: 'Haven',
      encounterTypes: [{ label: 'Inbound call' }, { label: '  inbound   CALL ' }],
    }, { status: 409, code: 'DUPLICATE_KEY', fields: ['encounterTypes.1.label'], details: { collection: 'programs', key: 'encounterTypes.label' } });
  });

  // @spec MDATA-ENC-004
  it('rejects 51 entries with 422 at encounterTypes and accepts 50', async () => {
    const server = await start();
    const labels = (n) => Array.from({ length: n }, (_, i) => ({ label: `Encounter type ${i + 1}` }));
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', encounterTypes: labels(51) }, { fields: ['encounterTypes'] });

    const data = await expectCreated(server, { programCode: 'HAVEN', name: 'Haven', encounterTypes: labels(50) });
    expect(data.encounterTypes).toHaveLength(50);
  });
});
