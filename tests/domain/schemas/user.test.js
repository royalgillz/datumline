// IAM's `users` record schema and `POST /api/users` request schema in the
// shared domain module (src/domain/schemas/user.js), checked through DATA's
// `validate(schema, value) -> { ok, value, fields }` wrapper.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md,
// User Records and Lifecycle, User record:
//   - `name`: required, 1 to 100 characters after trimming, not unique;
//   - `email`: required, a valid email address of at most 254 characters;
//   - `role`: one of the six role keys (never a display label);
//   - `programCodes`: program codes; always `[]` for an Administrator; may be
//     empty for a program-scoped role (the no-program state);
//   - `status`: `active` or `inactive`;
//   - `deactivation`: `{ atIso, byUserId, reason }` while inactive, `reason`
//     optional multiline text; null while active;
//   - `credentialState`: `{ hasPassword, linkedProviders[], pendingLink }`;
// with the shared record envelope and an `id` of `USR-<ULID>`; users are not
// soft-deletable, so the record has no `deleted` key. `POST /api/users` takes
// `{ name, email, role, programCodes }`. IAM stores no lead field (Lead
// relationship). Schemas are strict (data-platform design, Shared Domain
// Module, "Schema validation"), and `fields` keys are dotted failing paths.
//
// Module contract: data-platform design, Module Map (slice 2), shared domain
// module files (`schemas/user.js`, owner IAM); identity-access design, Module
// map (`src/domain/schemas/user.js`: the `users` record schema and the
// `POST /api/users` request schema). Neither design names the exports; these
// tests fix them as:
//   - `userRecordSchema`: the stored `users` record;
//   - `createUserRequestSchema`: the `POST /api/users` request body.
//
// Test data only: every name and email below is fictional.
//
// Not asserted, because no design or spec fixes it: the wording of display
// messages, whether the parsed `name` is returned trimmed, email lower-casing
// (IAM-USER-005, a handler rule), email and program existence or uniqueness
// (handler rules, IAM-USER-006), whether a missing `reason` may also be
// written as null, whether `deactivation.byUserId` may be null, and whether
// the request schema itself rejects program codes for an Administrator.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { createUserRequestSchema, userRecordSchema } from '../../../src/domain/schemas/user.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { START_ISO } from '../../helpers/server/timings.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];
const SCOPED_ROLE_KEYS = ROLE_KEYS.filter((r) => r !== 'administrator');
const ROLE_LABELS = ['QAS', 'QA Lead', 'Operational Personnel', 'Operational Lead', 'Program Director', 'Administrator'];

const USER_ID = `USR-${testUlid(1)}`;
const ADMIN_ID = `USR-${testUlid(2)}`;
const DEACTIVATED_AT_ISO = '2026-10-06T09:30:00.000Z';

/** An email address of exactly `length` characters (local part 64, labels at most 63). */
function emailOfLength(length) {
  // 64 + '@' + 63 + '.' + 63 + '.' + k + '.org' = 197 + k characters.
  const email = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(length - 197)}.org`;
  if (email.length !== length) throw new Error(`emailOfLength built ${email.length} characters, not ${length}`);
  return email;
}

/** A valid stored active QAS record; `overrides` replace top-level keys. */
function activeRecord(overrides = {}) {
  return {
    id: USER_ID,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: ADMIN_ID,
    updatedAtIso: START_ISO,
    updatedByUserId: ADMIN_ID,
    name: 'Test Quality Analyst',
    email: 'test.qas@example.org',
    role: 'qas',
    programCodes: ['HAVEN'],
    status: 'active',
    deactivation: null,
    credentialState: { hasPassword: false, linkedProviders: [], pendingLink: null },
    ...overrides,
  };
}

/** A valid stored inactive QAS record. */
function inactiveRecord(deactivation = { atIso: DEACTIVATED_AT_ISO, byUserId: ADMIN_ID, reason: 'Left the pilot team.' }) {
  return activeRecord({ status: 'inactive', deactivation, version: 2, updatedAtIso: DEACTIVATED_AT_ISO });
}

/** A valid `POST /api/users` body; `overrides` replace top-level keys. */
function createRequest(overrides = {}) {
  return {
    name: 'Test Quality Analyst',
    email: 'test.qas@example.org',
    role: 'qas',
    programCodes: ['HAVEN'],
    ...overrides,
  };
}

/** Omits one top-level key. */
function without(value, key) {
  const copy = { ...value };
  delete copy[key];
  return copy;
}

function expectValid(schema, value) {
  const result = validate(schema, value);
  expect(result.fields).toEqual({});
  expect(result.ok).toBe(true);
  return result;
}

function expectInvalidAt(schema, value, path) {
  const result = validate(schema, value);
  expect(result.ok).toBe(false);
  expect(Object.keys(result.fields)).toContain(path);
  expect(typeof result.fields[path]).toBe('string');
  expect(result.fields[path].length).toBeGreaterThan(0);
  return result;
}

/** Both schemas carry name, email, role and programCodes with the same rules. */
const SHAPES = [
  ['users record (userRecordSchema)', () => userRecordSchema, activeRecord],
  ['POST /api/users request (createUserRequestSchema)', () => createUserRequestSchema, createRequest],
];

describe('valid fixtures', () => {
  // @spec IAM-USER-003, IAM-USER-004, IAM-USER-007, IAM-USER-009, IAM-USER-011
  it('accepts the active record fixture and returns its values', () => {
    const { value } = expectValid(userRecordSchema, activeRecord());
    expect(value.role).toBe('qas');
    expect(value.status).toBe('active');
    expect(value.deactivation).toBeNull();
    expect(value.programCodes).toEqual(['HAVEN']);
  });

  // @spec IAM-USER-003, IAM-USER-004, IAM-USER-007
  it('accepts the create request fixture', () => {
    const { value } = expectValid(createUserRequestSchema, createRequest());
    expect(value).toEqual(createRequest());
  });
});

describe.each(SHAPES)('%s', (_label, schemaOf, build) => {
  describe('role', () => {
    // @spec IAM-ROLE-002, IAM-USER-007
    it.each(ROLE_KEYS)('accepts the role key %s', (role) => {
      const programCodes = role === 'administrator' ? [] : ['HAVEN'];
      const { value } = expectValid(schemaOf(), build({ role, programCodes }));
      expect(value.role).toBe(role);
    });

    // @spec IAM-ROLE-005, IAM-USER-007
    it.each(ROLE_LABELS)('rejects the display label %j in place of a role key', (label) => {
      const programCodes = label === 'Administrator' ? [] : ['HAVEN'];
      expectInvalidAt(schemaOf(), build({ role: label, programCodes }), 'role');
    });

    // @spec IAM-ROLE-002, IAM-USER-007
    it('rejects a missing role', () => {
      expectInvalidAt(schemaOf(), without(build(), 'role'), 'role');
    });

    // @spec IAM-ROLE-002, IAM-USER-007
    it.each([
      ['an unknown key', 'supervisor'],
      ['a near miss in case', 'QA_LEAD'],
      ['the empty string', ''],
      ['null', null],
      ['a list of one role key', ['qas']],
      ['a list of two role keys', ['qas', 'qa_lead']],
    ])('rejects %s as the role', (_what, role) => {
      expectInvalidAt(schemaOf(), build({ role }), 'role');
    });
  });

  describe('name', () => {
    // @spec IAM-USER-003
    it.each([
      ['one character', 'A'],
      ['one character with surrounding spaces', '  A  '],
      ['100 characters', 'n'.repeat(100)],
      ['100 characters after trimming', `   ${'n'.repeat(100)}   `],
    ])('accepts %s', (_what, name) => {
      expectValid(schemaOf(), build({ name }));
    });

    // @spec IAM-USER-003
    it.each([
      ['the empty string', ''],
      ['only spaces', '    '],
      ['101 characters', 'n'.repeat(101)],
      ['101 characters after trimming', `  ${'n'.repeat(101)}  `],
      ['a number', 42],
      ['null', null],
    ])('rejects %s', (_what, name) => {
      expectInvalidAt(schemaOf(), build({ name }), 'name');
    });

    // @spec IAM-USER-003
    it('rejects a missing name', () => {
      expectInvalidAt(schemaOf(), without(build(), 'name'), 'name');
    });
  });

  describe('email', () => {
    // @spec IAM-USER-004
    it('accepts an email of exactly 254 characters', () => {
      const email = emailOfLength(254);
      expect(email).toHaveLength(254);
      expectValid(schemaOf(), build({ email }));
    });

    // @spec IAM-USER-004
    it('rejects an email of 255 characters', () => {
      const email = emailOfLength(255);
      expect(email).toHaveLength(255);
      expectInvalidAt(schemaOf(), build({ email }), 'email');
    });

    // @spec IAM-USER-004
    it.each([
      'not-an-email',
      '@example.org',
      'test.user@',
      'test user@example.org',
      'test@@example.org',
      'test.user.example.org',
      '',
    ])('rejects the invalid email %j', (email) => {
      expectInvalidAt(schemaOf(), build({ email }), 'email');
    });

    // @spec IAM-USER-004
    it('rejects a missing email', () => {
      expectInvalidAt(schemaOf(), without(build(), 'email'), 'email');
    });
  });

  describe('programCodes', () => {
    // @spec IAM-USER-008
    it.each(SCOPED_ROLE_KEYS)('accepts an empty programCodes for the program-scoped role %s', (role) => {
      const { value } = expectValid(schemaOf(), build({ role, programCodes: [] }));
      expect(value.programCodes).toEqual([]);
    });

    // @spec IAM-SCOPE-003
    it('accepts an Administrator with programCodes []', () => {
      const { value } = expectValid(schemaOf(), build({ role: 'administrator', programCodes: [] }));
      expect(value.programCodes).toEqual([]);
    });
  });

  // @spec IAM-LEAD-001, IAM-ROLE-005
  it('rejects a stored lead field (unknown key leadUserId)', () => {
    expectInvalidAt(schemaOf(), build({ leadUserId: ADMIN_ID }), 'leadUserId');
  });

  // @spec IAM-ROLE-005
  it('rejects a role display label sent beside the key (unknown key roleLabel)', () => {
    expectInvalidAt(schemaOf(), build({ roleLabel: 'QA Lead' }), 'roleLabel');
  });
});

describe('users record: Administrator program codes', () => {
  // @spec IAM-SCOPE-003
  it('rejects an Administrator record holding a program code', () => {
    expectInvalidAt(userRecordSchema, activeRecord({ role: 'administrator', programCodes: ['HAVEN'] }), 'programCodes');
  });

  // @spec IAM-SCOPE-003
  it('rejects an Administrator record holding several program codes', () => {
    expectInvalidAt(
      userRecordSchema,
      activeRecord({ role: 'administrator', programCodes: ['HAVEN', 'OTHER'] }),
      'programCodes',
    );
  });

  // @spec IAM-SCOPE-003, IAM-USER-008
  it('accepts program codes on every program-scoped role', () => {
    for (const role of SCOPED_ROLE_KEYS) {
      expectValid(userRecordSchema, activeRecord({ role, programCodes: ['HAVEN', 'OTHER'] }));
    }
  });
});

describe('users record: status', () => {
  // @spec IAM-USER-009
  it('accepts active and inactive', () => {
    expect(validate(userRecordSchema, activeRecord()).ok).toBe(true);
    expect(validate(userRecordSchema, inactiveRecord()).ok).toBe(true);
  });

  // @spec IAM-USER-009
  it.each([
    ['a capitalized key', 'Active'],
    ['a label', 'Inactive'],
    ['another state', 'disabled'],
    ['a deletion state', 'deleted'],
    ['the empty string', ''],
    ['null', null],
    ['a boolean', true],
  ])('rejects %s as the status', (_what, status) => {
    expectInvalidAt(userRecordSchema, activeRecord({ status }), 'status');
  });

  // @spec IAM-USER-009
  it('rejects a missing status', () => {
    expectInvalidAt(userRecordSchema, without(activeRecord(), 'status'), 'status');
  });
});

describe('users record: deactivation', () => {
  // @spec IAM-USER-011
  it('holds deactivation null while active', () => {
    const { value } = expectValid(userRecordSchema, activeRecord({ deactivation: null }));
    expect(value.deactivation).toBeNull();
  });

  // @spec IAM-USER-011
  it('rejects a deactivation object while active', () => {
    expectInvalidAt(
      userRecordSchema,
      activeRecord({ deactivation: { atIso: DEACTIVATED_AT_ISO, byUserId: ADMIN_ID, reason: 'Left the pilot team.' } }),
      'deactivation',
    );
  });

  // @spec IAM-USER-010, IAM-USER-011
  it('rejects a record without the deactivation key', () => {
    expectInvalidAt(userRecordSchema, without(activeRecord(), 'deactivation'), 'deactivation');
    expectInvalidAt(userRecordSchema, without(inactiveRecord(), 'deactivation'), 'deactivation');
  });

  // @spec IAM-USER-010
  it('holds { atIso, byUserId, reason } while inactive', () => {
    const { value } = expectValid(userRecordSchema, inactiveRecord());
    expect(value.status).toBe('inactive');
    expect(value.deactivation).toEqual({
      atIso: DEACTIVATED_AT_ISO,
      byUserId: ADMIN_ID,
      reason: 'Left the pilot team.',
    });
  });

  // @spec IAM-USER-010
  it('accepts an inactive record whose deactivation has no reason', () => {
    const { value } = expectValid(userRecordSchema, inactiveRecord({ atIso: DEACTIVATED_AT_ISO, byUserId: ADMIN_ID }));
    expect(value.deactivation.atIso).toBe(DEACTIVATED_AT_ISO);
    expect(value.deactivation.byUserId).toBe(ADMIN_ID);
    expect(value.deactivation.reason ?? null).toBeNull();
  });

  // @spec IAM-USER-010
  it('normalizes the reason as multiline text', () => {
    const { value } = expectValid(
      userRecordSchema,
      inactiveRecord({ atIso: DEACTIVATED_AT_ISO, byUserId: ADMIN_ID, reason: '  Moved to\r\nanother team.\r\n  ' }),
    );
    expect(value.deactivation.reason).toBe('Moved to\nanother team.');
  });

  // @spec IAM-USER-010
  it('rejects deactivation null while inactive', () => {
    expectInvalidAt(userRecordSchema, inactiveRecord(null), 'deactivation');
  });

  // @spec IAM-USER-010
  it('rejects a deactivation missing atIso or byUserId', () => {
    const r1 = validate(userRecordSchema, inactiveRecord({ byUserId: ADMIN_ID, reason: 'x' }));
    expect(r1.ok).toBe(false);
    expect(Object.keys(r1.fields)).toContain('deactivation.atIso');
    const r2 = validate(userRecordSchema, inactiveRecord({ atIso: DEACTIVATED_AT_ISO, reason: 'x' }));
    expect(r2.ok).toBe(false);
    expect(Object.keys(r2.fields)).toContain('deactivation.byUserId');
  });

  // @spec IAM-USER-010
  it.each([
    ['a date without a time', '2026-10-06'],
    ['an offset instead of Z', '2026-10-06T09:30:00+01:00'],
    ['free text', 'yesterday'],
  ])('rejects %s as deactivation.atIso', (_what, atIso) => {
    expectInvalidAt(userRecordSchema, inactiveRecord({ atIso, byUserId: ADMIN_ID }), 'deactivation.atIso');
  });

  // @spec IAM-USER-010
  it.each([
    ['a name', 'Test Administrator'],
    ['an email', 'test.admin@example.org'],
    ['an ID with another prefix', `PRG-${testUlid(3)}`],
  ])('rejects %s as deactivation.byUserId', (_what, byUserId) => {
    expectInvalidAt(userRecordSchema, inactiveRecord({ atIso: DEACTIVATED_AT_ISO, byUserId }), 'deactivation.byUserId');
  });

  // @spec IAM-USER-010
  it('rejects an unknown key inside deactivation', () => {
    expectInvalidAt(
      userRecordSchema,
      inactiveRecord({ atIso: DEACTIVATED_AT_ISO, byUserId: ADMIN_ID, reason: 'x', note: 'extra' }),
      'deactivation.note',
    );
  });
});
