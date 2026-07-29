// IAM identity-provider registry and the `local` adapter
// (server/iam/providers.js).
//
// Expected behavior: docs/intent/identity-access/identity-access-design.md,
// Sign-in, Identity-provider abstraction (the IdentityProvider interface, the
// ExternalIdentity shape, `local` enabled only on loopback or with
// GL_AUTH_ALLOW_LOCAL=1, roles and programs only from the user record).
//
// Module contract (identity-access design, Code modules,
// `server/iam/providers.js`: "the IdentityProvider registry and the local
// adapter"; `server/iam/config.js`: `loadIamConfig(env)`. The design does not
// name the providers exports, so these tests fix them as):
//   - `createProviders({ config, findUserByEmail, credentialFor })`, where
//     `config` is `loadIamConfig(env)`, `findUserByEmail(normalizedEmail)`
//     returns the user record or null and `credentialFor(userId)` the
//     credentials entry or null (either may also return a promise), returning
//     `{ localEnabled, get(id), list() }`: `get` returns the enabled adapter
//     with that `id` or null, `list` the enabled adapters;
//   - the `local` adapter is `{ id: 'local', kind: 'password', label,
//     trustEmailForLinking, authenticate(req) }`, and
//     `authenticate({ body: { email, password } })` resolves to an
//     ExternalIdentity for a correct password and rejects with an error whose
//     `code` is `INVALID_CREDENTIALS` for a wrong one.
//
// Final location: tests/server/iam/providers.test.js (Vitest project "server").
// Test data only: every name, email and password below is fictional.
import { describe, expect, it } from 'vitest';

import { hashSync } from 'bcryptjs';

import { loadIamConfig } from '../../../server/iam/config.js';
import { createProviders } from '../../../server/iam/providers.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { START_ISO } from '../../helpers/server/timings.js';

const SECRET = '4f9c2a7e1b8d3c6f0a5e9b2d7c1f4a8e3b6d0c9f2a5e8b1d4c7f0a3e6b9d2c5f';
const PASSWORD = 'Harbor-Lantern-Quilt-42';
const USER_ID = `USR-${testUlid(301)}`;
const HASH = hashSync(PASSWORD, 10);

const EXTERNAL_IDENTITY_KEYS = ['displayName', 'email', 'emailTrusted', 'issuer', 'provider', 'subject', 'tenantId'];

const QAS_USER = Object.freeze({
  id: USER_ID,
  version: 1,
  createdAtIso: START_ISO,
  createdByUserId: null,
  updatedAtIso: START_ISO,
  updatedByUserId: null,
  name: 'Test QAS',
  email: 'qas@test.local',
  role: 'qas',
  programCodes: ['HAVEN'],
  status: 'active',
  deactivation: null,
  credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
});

function config(env = {}) {
  return loadIamConfig({ NODE_ENV: 'test', GL_SESSION_SECRET: SECRET, ...env });
}

function providersFor(env) {
  return createProviders({
    config: config(env),
    findUserByEmail: (email) => (email === QAS_USER.email ? QAS_USER : null),
    credentialFor: (userId) => (userId === USER_ID ? { userId, passwordHash: HASH, passwordSetAtIso: START_ISO, sessionEpoch: 1 } : null),
  });
}

describe('server/iam/providers.js', () => {
  // @spec IAM-IDP-001
  it('offers the local adapter behind the IdentityProvider interface, with id local and kind password', () => {
    const providers = providersFor({ GL_HOST: '127.0.0.1' });
    const local = providers.get('local');

    expect(local).not.toBeNull();
    expect(local.id).toBe('local');
    expect(local.kind).toBe('password');
    expect(typeof local.label).toBe('string');
    expect(local.label.length).toBeGreaterThan(0);
    expect('trustEmailForLinking' in local).toBe(true);
    expect(typeof local.authenticate).toBe('function');
    expect(local.begin).toBeUndefined();
    expect(local.complete).toBeUndefined();
    expect(providers.list().map((p) => p.id)).toEqual(['local']);
  });

  // @spec IAM-IDP-002, IAM-IDP-003
  it('authenticates a correct password to an ExternalIdentity with exactly the designed keys and no role or program', async () => {
    const local = providersFor({ GL_HOST: '127.0.0.1' }).get('local');

    const identity = await local.authenticate({ body: { email: 'qas@test.local', password: PASSWORD } });

    expect(Object.keys(identity).sort()).toEqual(EXTERNAL_IDENTITY_KEYS);
    expect(identity.provider).toBe('local');
    expect(identity.subject).toBe(USER_ID);
    expect(identity.tenantId).toBeNull();
    expect(identity.email).toBe('qas@test.local');
    expect(typeof identity.emailTrusted).toBe('boolean');
    expect(identity).not.toHaveProperty('role');
    expect(identity).not.toHaveProperty('programCodes');
    expect(identity).not.toHaveProperty('groups');
  }, 20_000);

  // @spec IAM-IDP-001
  it('rejects a wrong password with INVALID_CREDENTIALS', async () => {
    const local = providersFor({ GL_HOST: '127.0.0.1' }).get('local');

    await expect(local.authenticate({ body: { email: 'qas@test.local', password: 'Wrong-Pebble-Orchard-93' } })).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
  }, 20_000);

  // @spec IAM-LOGIN-023
  it.each([
    ['127.0.0.1', {}],
    ['localhost', {}],
    ['::1', {}],
  ])('enables the local provider when bound to loopback (%s)', (host, extra) => {
    const providers = providersFor({ GL_HOST: host, ...extra });

    expect(providers.localEnabled).toBe(true);
    expect(providers.get('local')?.id).toBe('local');
  });

  // @spec IAM-LOGIN-023
  it('disables the local provider when bound to 0.0.0.0 without GL_AUTH_ALLOW_LOCAL', () => {
    const providers = providersFor({ GL_HOST: '0.0.0.0' });

    expect(providers.localEnabled).toBe(false);
    expect(providers.get('local')).toBeNull();
    expect(providers.list()).toEqual([]);
  });

  // @spec IAM-LOGIN-023
  it('keeps the local provider off on 0.0.0.0 when GL_AUTH_ALLOW_LOCAL is 0', () => {
    const providers = providersFor({ GL_HOST: '0.0.0.0', GL_AUTH_ALLOW_LOCAL: '0' });

    expect(providers.localEnabled).toBe(false);
    expect(providers.get('local')).toBeNull();
  });

  // @spec IAM-LOGIN-023
  it('enables the local provider on 0.0.0.0 when GL_AUTH_ALLOW_LOCAL=1', () => {
    const providers = providersFor({ GL_HOST: '0.0.0.0', GL_AUTH_ALLOW_LOCAL: '1' });

    expect(providers.localEnabled).toBe(true);
    expect(providers.get('local')?.kind).toBe('password');
  });

  // @spec IAM-IDP-004
  it('has no redirect provider in the pilot, so an OIDC provider name resolves to nothing', () => {
    const providers = providersFor({ GL_HOST: '127.0.0.1' });

    expect(providers.get('entra')).toBeNull();
    expect(providers.get('oidc-example')).toBeNull();
    expect(providers.list().filter((p) => p.kind === 'redirect')).toEqual([]);
  });
});
