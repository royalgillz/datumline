// @vitest-environment node
//
// User references in stored records are `USR-<ULID>` IDs, never a name or an
// email (identity-access design, User record; data-platform design, Shared
// conventions, record envelope and Audit Event Store). These cases cover the
// user references the schemas of sub-slice 2b hold: the envelope's
// createdByUserId and updatedByUserId, the soft-delete marker's byUserId, the
// audit event's actorUserId and the user record's deactivation.byUserId.
// Assignment fields and notification routes arrive with their components.
//
// Test data only: every name and email below is fictional.

import { describe, expect, it } from 'vitest';

import { auditEventSchema, deletedSchema, envelopeShape, nullableUserId, userId } from '../../../src/domain/schemas/envelope.js';
import { userRecordSchema } from '../../../src/domain/schemas/user.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { START_ISO } from '../../helpers/server/timings.js';

const USER_ID = `USR-${testUlid(1)}`;
const ADMIN_ID = `USR-${testUlid(2)}`;
const NOT_IDS = ['Test QA Lead', 'qa.lead@test.local', 'QA.Lead@Test.Local', `usr-${testUlid(3).toLowerCase()}`, testUlid(4), ''];

describe('user references are USR- IDs', () => {
  // @spec IAM-USER-015
  it('accepts a USR-<ULID> and refuses a name, an email or a bare ULID as a user reference', () => {
    expect(userId.safeParse(USER_ID).success).toBe(true);
    expect(nullableUserId.safeParse(null).success).toBe(true);
    for (const value of NOT_IDS) {
      expect(userId.safeParse(value).success, value).toBe(false);
      expect(nullableUserId.safeParse(value).success, value).toBe(false);
    }
  });

  // @spec IAM-USER-015
  it('refuses a name or email in the envelope, the deletion marker, an audit actor and a deactivation', () => {
    const envelope = { id: 'X-1', version: 1, createdAtIso: START_ISO, createdByUserId: ADMIN_ID, updatedAtIso: START_ISO, updatedByUserId: ADMIN_ID };
    const envelopeFields = envelopeShape();
    for (const field of ['createdByUserId', 'updatedByUserId']) {
      expect(envelopeFields[field].safeParse(envelope[field]).success).toBe(true);
      expect(envelopeFields[field].safeParse('Test Administrator').success).toBe(false);
      expect(envelopeFields[field].safeParse('admin@test.local').success).toBe(false);
    }
    expect(deletedSchema.safeParse({ atIso: START_ISO, byUserId: ADMIN_ID, reason: 'Duplicate entry.' }).success).toBe(true);
    expect(deletedSchema.safeParse({ atIso: START_ISO, byUserId: 'admin@test.local', reason: 'Duplicate entry.' }).success).toBe(false);

    const audit = {
      id: `AUD-${testUlid(5)}`,
      atIso: START_ISO,
      actorUserId: ADMIN_ID,
      actorRole: 'administrator',
      actorNameSnapshot: 'Test Administrator',
      source: 'user',
      action: 'user.updated',
      entityType: 'user',
      entityId: USER_ID,
      programCode: null,
      details: {},
    };
    expect(auditEventSchema.safeParse(audit).success).toBe(true);
    expect(auditEventSchema.safeParse({ ...audit, actorUserId: 'Test Administrator' }).success).toBe(false);
    expect(auditEventSchema.safeParse({ ...audit, actorUserId: 'admin@test.local' }).success).toBe(false);

    const user = {
      id: USER_ID,
      version: 2,
      createdAtIso: START_ISO,
      createdByUserId: ADMIN_ID,
      updatedAtIso: START_ISO,
      updatedByUserId: ADMIN_ID,
      name: 'Test QAS',
      email: 'qas@test.local',
      role: 'qas',
      programCodes: ['HAVEN'],
      status: 'inactive',
      deactivation: { atIso: START_ISO, byUserId: ADMIN_ID, reason: 'Moved to another team.' },
      credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
    };
    expect(userRecordSchema.safeParse(user).success).toBe(true);
    expect(userRecordSchema.safeParse({ ...user, deactivation: { ...user.deactivation, byUserId: 'admin@test.local' } }).success).toBe(false);
    expect(userRecordSchema.safeParse({ ...user, createdByUserId: 'Test Administrator' }).success).toBe(false);
  });
});
