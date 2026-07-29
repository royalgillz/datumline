// POST /api/auth/logout: destroys the caller's session record and writes
// user.signed_out with details.provider; the session cookie no longer
// authenticates afterwards.
//
// Expected behavior: docs/intent/identity-access/identity-access-design.md,
// Sessions (Session lifecycle: Active to Ended on sign-out), Error Codes and
// Audit Action Codes (`user.signed_out`, `details.provider`;
// `UNAUTHENTICATED` reason `missing` for an unknown session), Request Pipeline
// and Session Checks (logout is not public, so it carries the expected-user
// header; it is a mutating request, so it carries the allowed Origin).
//
// The success status of logout is not fixed by the designs; these tests
// accept 200 or 204.
//
// Final location: tests/api/iam/logout.test.js (Vitest project "api").
// Test data only: every name, email and password is fictional.
import { afterEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';
import { auditEventsOf, getMe, LOGIN_USER, PASSWORD, sessionCookieOf, signIn, signOut, startIamServer } from '../../helpers/server/iam-login-server.js';

const { admin } = LOGIN_USER;

async function signedInCookie(server) {
  const res = await signIn(server, 'admin@test.local', PASSWORD);
  expect(res.status).toBe(200);
  const cookie = sessionCookieOf(res);
  expect(cookie).not.toBeNull();
  return cookie;
}

afterEach(async () => {
  await closeAllTestServers();
});

describe('POST /api/auth/logout', () => {
  // @spec IAM-SESS-001, IAM-AUDIT-001
  it('removes the session record and writes user.signed_out with provider local; the next request is 401 missing', async () => {
    const server = await startIamServer();
    const cookie = await signedInCookie(server);
    expect((await getMe(server, cookie)).status).toBe(200);

    const res = await signOut(server, cookie, admin.id);

    expect([200, 204]).toContain(res.status);
    const events = await auditEventsOf(server, 'user.signed_out');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'user.signed_out', entityType: 'user', entityId: admin.id, atIso: START_ISO });
    expect(events[0].details).toMatchObject({ provider: 'local' });

    const after = await getMe(server, cookie);
    expectErrorEnvelope(after, { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'missing' } });
  }, 30_000);

  // @spec IAM-SESS-001
  it("ends only the caller's session: another session of the same user stays valid", async () => {
    const server = await startIamServer();
    const first = await signedInCookie(server);
    const second = await signedInCookie(server);
    expect(second).not.toBe(first);

    const res = await signOut(server, first, admin.id);

    expect([200, 204]).toContain(res.status);
    expectErrorEnvelope(await getMe(server, first), { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'missing' } });
    const stillIn = await getMe(server, second);
    expect(stillIn.status).toBe(200);
    expect(stillIn.body.data.user.id).toBe(admin.id);
  }, 30_000);

  // @spec IAM-SESS-001
  it('refuses a second logout with the ended cookie as 401 missing and writes no second user.signed_out', async () => {
    const server = await startIamServer();
    const cookie = await signedInCookie(server);
    await signOut(server, cookie, admin.id);

    const again = await signOut(server, cookie, admin.id);

    expectErrorEnvelope(again, { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'missing' } });
    expect(await auditEventsOf(server, 'user.signed_out')).toHaveLength(1);
  }, 30_000);
});
