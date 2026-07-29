// @vitest-environment node
// The usable-Administrator rule (sub-slice 2b; identity-access design: User
// Records and Lifecycle > Self-protection and the last Administrator,
// Startup validation row "No usable Administrator", Health conditions
// `iam.administrators`).
//
// A usable Administrator has role `administrator`, status `active`, and
// either a password hash while the `local` provider is enabled or at least
// one linked identity for an enabled provider. A pending setup token does
// not count.
//
// Module contract this file relies on (the design's Code modules table gives
// the startup validation and the `iam.administrators` health condition to
// server/iam/validation.js and server/iam/health.js and names no function,
// so this header fixes the function and its home):
//   - server/iam/validation.js exports
//     isUsableAdministrator(user, credentials, { enabledProviders }) -> boolean,
//     where `user` is a stored users record, `credentials` the credentials
//     document ({ schemaVersion, credentials, identities, tokens, signIns })
//     and `enabledProviders` an array of enabled provider IDs (`local`,
//     `oidc-<name>`, `entra`).
// Test data only: every value below is fictional.

import bcrypt from 'bcryptjs';
import { describe, expect, it } from 'vitest';

import { isUsableAdministrator } from '../../../server/iam/validation.js';

import { sha256Hex, TEST_USER } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { START_ISO } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const HASH = bcrypt.hashSync('Fictional-Usable-Admin-Pass', 4);
const LOCAL_ONLY = Object.freeze({ enabledProviders: Object.freeze(['local']) });

function adminRecord({ status = 'active', role = 'administrator', hasPassword = true } = {}) {
  return {
    id: ADMIN.id,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    name: ADMIN.name,
    email: 'admin@test.local',
    role,
    programCodes: [],
    status,
    deactivation: status === 'inactive' ? { atIso: START_ISO, byUserId: TEST_USER.qaLead.id, reason: 'Left the team.' } : null,
    credentialState: { hasPassword, linkedProviders: [], pendingLink: null },
  };
}

function credentials({ passwordHash = HASH, identities = [], tokens = [] } = {}) {
  return {
    schemaVersion: 1,
    credentials: [{ userId: ADMIN.id, passwordHash, passwordSetAtIso: passwordHash ? START_ISO : null, sessionEpoch: 1 }],
    identities,
    tokens,
    signIns: [],
  };
}

function linkedIdentity(provider) {
  return {
    id: `IDN-${testUlid(31)}`,
    userId: ADMIN.id,
    provider,
    issuer: 'https://idp.test.local',
    tenantId: null,
    subject: 'sub-fictional-admin',
    emailAtLink: 'admin@test.local',
    linkedAtIso: START_ISO,
    linkedByUserId: ADMIN.id,
  };
}

function pendingSetupToken() {
  return {
    id: `TKN-${testUlid(32)}`,
    tokenHash: sha256Hex('fictional-admin-setup-token'),
    userId: ADMIN.id,
    purpose: 'setup',
    issuedAtIso: START_ISO,
    issuedByUserId: ADMIN.id,
    expiresAtIso: '2026-10-08T14:00:00.000Z',
    usedAtIso: null,
    revokedAtIso: null,
  };
}

describe('isUsableAdministrator', () => {
  // @spec IAM-GUARD-001
  it('is true for an active Administrator with a password hash while local is enabled', () => {
    expect(isUsableAdministrator(adminRecord(), credentials(), LOCAL_ONLY)).toBe(true);
  });

  // @spec IAM-GUARD-001
  it('is false for the same Administrator when the local provider is not enabled', () => {
    expect(isUsableAdministrator(adminRecord(), credentials(), { enabledProviders: [] })).toBe(false);
    expect(isUsableAdministrator(adminRecord(), credentials(), { enabledProviders: ['oidc-test'] })).toBe(false);
  });

  // @spec IAM-GUARD-002, IAM-GUARD-001
  it('is false for an active Administrator with only a pending setup token', () => {
    const doc = credentials({ passwordHash: null, tokens: [pendingSetupToken()] });
    expect(isUsableAdministrator(adminRecord({ hasPassword: false }), doc, LOCAL_ONLY)).toBe(false);
  });

  // @spec IAM-GUARD-001
  it('is false for an inactive Administrator with a password hash', () => {
    expect(isUsableAdministrator(adminRecord({ status: 'inactive' }), credentials(), LOCAL_ONLY)).toBe(false);
  });

  // @spec IAM-GUARD-001
  it('is false for an active user with a hash whose role is not administrator', () => {
    expect(isUsableAdministrator(adminRecord({ role: 'qa_lead' }), credentials(), LOCAL_ONLY)).toBe(false);
  });

  // @spec IAM-GUARD-001
  it('is true with a linked identity for an enabled provider and no hash, false when that provider is disabled', () => {
    const doc = credentials({ passwordHash: null, identities: [linkedIdentity('oidc-test')] });
    const record = adminRecord({ hasPassword: false });
    expect(isUsableAdministrator(record, doc, { enabledProviders: ['local', 'oidc-test'] })).toBe(true);
    expect(isUsableAdministrator(record, doc, LOCAL_ONLY)).toBe(false);
  });

  // @spec IAM-GUARD-001
  it('is false for an Administrator with no credentials entry at all', () => {
    const doc = { schemaVersion: 1, credentials: [], identities: [], tokens: [], signIns: [] };
    expect(isUsableAdministrator(adminRecord(), doc, LOCAL_ONLY)).toBe(false);
  });
});
