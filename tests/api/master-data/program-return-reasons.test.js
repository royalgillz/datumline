// @vitest-environment node
//
// API tests for each program's embedded return reason list at program create
// and activation (sub-slice 2c addendum, built before EVAL's 2e): the default
// list for a program created without `returnReasons`, a given list stored in
// order, the code and label rules, the 30-entry cap, uniqueness ranked last
// in business validation, and the return reason clause of the completeness
// check.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Return reason list: `returnReasons: [{ code, label, status }]`, status
//     `active` or `inactive`; `code` 2 to 40 characters of lower-case letters,
//     digits and `_` starting with a letter, trimmed and lower-cased by the
//     server, unique within the program; `label` 1 to 60 characters, unique
//     case-insensitively after collapsing runs of whitespace; at most 30
//     entries; a program created without `returnReasons` receives the default
//     list rating_too_high, rating_too_low, evidence_missing,
//     flag_wrong_or_missing, na_misapplied, rubric_ambiguous,
//     encounter_details_wrong with their labels, each Active; a create
//     carrying `returnReasons: [{ code, label }]` replaces the default list;
//     an Active program always keeps at least one Active return reason;
//   - Program: a program is complete only when at least one return reason is
//     Active (MDATA-RTN-010), and activation reports "Add at least one active
//     return reason." on `returnReasons`;
//   - Write Actions and Errors: the program create body carries
//     `returnReasons: [{ code, label }]`; `409 DUPLICATE_KEY` only when
//     uniqueness is the sole failure, otherwise `422` listing every path;
//   - Build slices: the list, its default content, the completeness rule and
//     the functions EVAL calls ship in the sub-slice 2c addendum;
// and docs/intent/data-platform/data-platform-design.md (Error envelope,
// Endpoint style).
//
// The server runs in-process with the real IAM, MDATA and SLA components, a
// temporary store, the manual clock and a signed-in Administrator
// (startMasterDataServer). A program whose every return reason is Inactive is
// prepared by editing the committed store of a first server, since no slice-2
// action changes a return reason's status (mdata-store-setup.js).
//
// Read where no design names more: a uniqueness failure inside one create
// names the later entry's path (`returnReasons.1.code`), as the encounter
// type label rule does in program-create.test.js; `details.collection` is
// `programs`, where the list is embedded.
//
// Test data only: every code and label below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { prepareMasterDataStore, startFromDocument, storedRecord, createRubric } from '../../helpers/server/mdata-store-setup.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const DEFAULT_RETURN_REASONS = Object.freeze([
  { code: 'rating_too_high', label: 'Rating too high', status: 'active' },
  { code: 'rating_too_low', label: 'Rating too low', status: 'active' },
  { code: 'evidence_missing', label: 'Evidence missing', status: 'active' },
  { code: 'flag_wrong_or_missing', label: 'Wrong or missing flag', status: 'active' },
  { code: 'na_misapplied', label: 'N/A misapplied', status: 'active' },
  { code: 'rubric_ambiguous', label: 'Rubric ambiguous', status: 'active' },
  { code: 'encounter_details_wrong', label: 'Encounter details wrong', status: 'active' },
]);

afterEach(async () => {
  await closeAllTestServers();
});

function createProgram(server, body) {
  return server.client.create('programs', body);
}

async function expectCreated(server, body) {
  const res = await createProgram(server, body);
  expectActionEnvelope(res, { status: 201 });
  return res.body.data;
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

const reasons = (n) => Array.from({ length: n }, (_, i) => ({ code: `reason_${i + 1}`, label: `Reason ${i + 1}` }));

describe('POST /api/programs: the default return reason list', () => {
  // @spec MDATA-RTN-001, MDATA-RTN-002, MDATA-WRITE-007
  it('stores the seven default entries, each Active, in the designed order when the create carries no returnReasons', async () => {
    const server = await startMasterDataServer();
    const data = await expectCreated(server, { programCode: 'HAVEN', name: 'Haven' });

    const stored = server.repo.get('programs', 'HAVEN').returnReasons;
    expect(stored).toEqual(DEFAULT_RETURN_REASONS);
    for (const entry of stored) expect(Object.keys(entry).sort()).toEqual(['code', 'label', 'status']);
    expect(data.returnReasons).toEqual(DEFAULT_RETURN_REASONS);
  });

  // @spec MDATA-RTN-002
  it('gives every program its own copy of the default list', async () => {
    const server = await startMasterDataServer();
    await expectCreated(server, { programCode: 'HAVEN', name: 'Haven' });
    await expectCreated(server, { programCode: 'OTHER', name: 'Other Program' });
    expect(server.repo.get('programs', 'OTHER').returnReasons).toEqual(DEFAULT_RETURN_REASONS);
    expect(server.repo.get('programs', 'HAVEN').returnReasons).toEqual(DEFAULT_RETURN_REASONS);
  });
});

describe('POST /api/programs: a given return reason list', () => {
  // @spec MDATA-RTN-003, MDATA-RTN-001, MDATA-WRITE-007
  it('stores the given entries, each Active, in the given order instead of the default list', async () => {
    const server = await startMasterDataServer();
    const data = await expectCreated(server, {
      programCode: 'HAVEN',
      name: 'Haven',
      returnReasons: [
        { code: 'script_not_followed', label: 'Script not followed' },
        { code: 'evidence_missing', label: 'Evidence missing' },
        { code: 'tone_concern', label: 'Tone concern' },
      ],
    });
    const expected = [
      { code: 'script_not_followed', label: 'Script not followed', status: 'active' },
      { code: 'evidence_missing', label: 'Evidence missing', status: 'active' },
      { code: 'tone_concern', label: 'Tone concern', status: 'active' },
    ];
    expect(server.repo.get('programs', 'HAVEN').returnReasons).toEqual(expected);
    expect(data.returnReasons).toEqual(expected);
  });

  // @spec MDATA-RTN-004
  it('trims and lower-cases a code before validating it', async () => {
    const server = await startMasterDataServer();
    await expectCreated(server, { programCode: 'HAVEN', name: 'Haven', returnReasons: [{ code: '  Tone_Concern ', label: 'Tone concern' }] });
    expect(server.repo.get('programs', 'HAVEN').returnReasons).toEqual([{ code: 'tone_concern', label: 'Tone concern', status: 'active' }]);
  });

  // @spec MDATA-RTN-005
  it.each([
    ['one character', 'a'],
    ['41 characters', `r${'x'.repeat(40)}`],
    ['a leading digit', '1st_reason'],
    ['a leading underscore', '_reason'],
    ['a hyphen', 'tone-concern'],
    ['an inner space', 'tone concern'],
    ['an empty code', ''],
    ['only spaces', '   '],
  ])('rejects a code with %s at returnReasons.0.code', async (_label, code) => {
    const server = await startMasterDataServer();
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', returnReasons: [{ code, label: 'Tone concern' }] }, {
      fields: ['returnReasons.0.code'],
    });
  });

  // @spec MDATA-RTN-005
  it('accepts codes of 2 and of 40 characters, digits and underscores after the first letter', async () => {
    const server = await startMasterDataServer();
    const forty = `r${'x'.repeat(39)}`;
    await expectCreated(server, {
      programCode: 'HAVEN',
      name: 'Haven',
      returnReasons: [
        { code: 'ab', label: 'Two characters' },
        { code: forty, label: 'Forty characters' },
        { code: 'step_2_missed', label: 'Step two missed' },
      ],
    });
    expect(server.repo.get('programs', 'HAVEN').returnReasons.map((r) => r.code)).toEqual(['ab', forty, 'step_2_missed']);
  });

  // @spec MDATA-RTN-007
  it('rejects an empty and a 61-character label at the label path, and accepts 60 characters', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', returnReasons: [{ code: 'tone_concern', label: '' }] }, {
      fields: ['returnReasons.0.label'],
    });
    await expectRejected(
      server,
      { programCode: 'HAVEN', name: 'Haven', returnReasons: [{ code: 'tone_concern', label: 'Tone concern' }, { code: 'too_long', label: 'L'.repeat(61) }] },
      { fields: ['returnReasons.1.label'] },
    );
    await expectCreated(server, { programCode: 'HAVEN', name: 'Haven', returnReasons: [{ code: 'tone_concern', label: 'L'.repeat(60) }] });
  });

  // @spec MDATA-RTN-009
  it('rejects 31 entries at returnReasons and accepts 30', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { programCode: 'HAVEN', name: 'Haven', returnReasons: reasons(31) }, { fields: ['returnReasons'] });
    const data = await expectCreated(server, { programCode: 'HAVEN', name: 'Haven', returnReasons: reasons(30) });
    expect(data.returnReasons).toHaveLength(30);
  });
});

describe('POST /api/programs: return reason uniqueness', () => {
  // @spec MDATA-RTN-006, MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY at returnReasons.1.code for a code equal after trimming and lower-casing', async () => {
    const server = await startMasterDataServer();
    await expectRejected(
      server,
      { programCode: 'HAVEN', name: 'Haven', returnReasons: [{ code: 'tone_concern', label: 'Tone concern' }, { code: ' TONE_CONCERN ', label: 'Tone issue' }] },
      { status: 409, code: 'DUPLICATE_KEY', fields: ['returnReasons.1.code'], details: { collection: 'programs', key: 'returnReasons.code' } },
    );
  });

  // @spec MDATA-RTN-008, MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY at returnReasons.1.label for a label equal case-insensitively after collapsing whitespace', async () => {
    const server = await startMasterDataServer();
    await expectRejected(
      server,
      { programCode: 'HAVEN', name: 'Haven', returnReasons: [{ code: 'tone_concern', label: 'Tone concern' }, { code: 'tone_issue', label: '  tone   CONCERN ' }] },
      { status: 409, code: 'DUPLICATE_KEY', fields: ['returnReasons.1.label'], details: { collection: 'programs', key: 'returnReasons.label' } },
    );
  });

  // @spec MDATA-RTN-006, MDATA-ERR-005
  it('answers 422 listing the duplicate code path and the other failing path when uniqueness is not the only failure', async () => {
    const server = await startMasterDataServer();
    const error = await expectRejected(
      server,
      { programCode: 'HAVEN', name: '', returnReasons: [{ code: 'tone_concern', label: 'Tone concern' }, { code: 'tone_concern', label: 'Tone issue' }] },
      { status: 422, code: 'VALIDATION_FAILED', fields: ['name', 'returnReasons.1.code'], details: { collection: 'programs' } },
    );
    expect(error.details.key).toBeDefined();
  });

  // @spec MDATA-RTN-006, MDATA-RTN-008
  it('accepts the same code and label in two different programs', async () => {
    const server = await startMasterDataServer();
    const list = [{ code: 'tone_concern', label: 'Tone concern' }];
    await expectCreated(server, { programCode: 'HAVEN', name: 'Haven', returnReasons: list });
    await expectCreated(server, { programCode: 'OTHER', name: 'Other Program', returnReasons: list });
  });
});

describe('program activation and the return reason clause (MDATA-RTN-010, MDATA-RTN-011)', () => {
  async function completeProgramWithStatuses(status) {
    const { document } = await prepareMasterDataStore({
      async setup(server) {
        const rubric = await createRubric(server.client, { name: 'Greeting and verification' });
        await createProgram(server, {
          programCode: 'HAVEN',
          name: 'Haven',
          rubrics: [{ rubricCode: rubric.code, weight: 100 }],
          encounterTypes: [{ label: 'Inbound call' }],
        }).then((res) => expectActionEnvelope(res, { status: 201 }));
        return {};
      },
      edit(doc) {
        const program = storedRecord(doc, 'programs', 'HAVEN');
        program.returnReasons = program.returnReasons.map((r) => ({ ...r, status }));
      },
    });
    return startFromDocument(document);
  }

  // @spec MDATA-RTN-010, MDATA-RTN-011, MDATA-PLIFE-007
  it('refuses to activate a program with no Active return reason with 422 PROGRAM_INCOMPLETE on returnReasons', async () => {
    const server = await completeProgramWithStatuses('inactive');
    const version = server.repo.get('programs', 'HAVEN').version;
    const revBefore = server.repo.storeRev();

    const res = await server.client.action('programs', 'HAVEN', 'activate', { baseVersion: version });
    const error = expectErrorEnvelope(res, {
      status: 422,
      code: 'PROGRAM_INCOMPLETE',
      fields: { returnReasons: 'Add at least one active return reason.' },
    });
    expect(Object.keys(error.details)).toEqual(['requestId']);
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('programs', 'HAVEN')).toMatchObject({ status: 'inactive', version });
  });

  // @spec MDATA-RTN-010
  it('activates the same complete program while its default return reasons are Active', async () => {
    const server = await completeProgramWithStatuses('active');
    const version = server.repo.get('programs', 'HAVEN').version;
    const res = await server.client.action('programs', 'HAVEN', 'activate', { baseVersion: version });
    expectActionEnvelope(res, { primary: { id: 'HAVEN', version: version + 1 } });
    expect(server.repo.get('programs', 'HAVEN').status).toBe('active');
  });
});
