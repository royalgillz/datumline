// In-process Groundline server on a seeded store, for the sub-slice 2h API
// tests of area A3. It starts the seed tests' component assembly
// (seed-runner.js seedComponents(): the production list from
// server/components/index.js with IAM built by createIamComponent on the test
// environment), on a copy of a seed run's store document and of the
// credential file the seed wrote beside it, through startTestServer
// (temporary directory, manual clock, scheduling off). The seed run itself
// is never written: both are copied into the server's own directory.
//
// Final location: tests/helpers/server/seed-a3-server.js (imports below are
// relative to that location).
//
// Test data only: the seeded store and its accounts are synthetic.
// @spec DATA-SEAM-001, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';

import { ANCHOR_ISO, seedComponents } from './seed-runner.js';
import { createSessionClient, postLogin, sessionCookieFrom } from './session-client.js';
import { startTestServer, TEST_ORIGIN } from './test-server.js';

/**
 * Starts the assembly on a copy of `run.document` and `run.credentials`.
 * @param {{ document: object, credentials: object }} run a seed run (seed-runner.js masterSeed or fullSeed)
 * @param {{ clockIso?: string }} [opts] the manual clock's start (default: the anchor)
 */
export async function startSeededServer(run, { clockIso = ANCHOR_ISO } = {}) {
  const server = await startTestServer({
    components: seedComponents(),
    clock: createManualClock(clockIso),
    store: structuredClone(run.document),
    siblingFiles: { 'credentials.json': structuredClone(run.credentials) },
  });

  /**
   * POST /api/auth/login with the allowed Origin. Resolves to the raw
   * response and, on success, a session client bound to the new session.
   */
  async function signInWith(email, password) {
    const res = await postLogin(server, { email, password, origin: TEST_ORIGIN });
    const cookie = res.status === 200 ? sessionCookieFrom(res.headers) : null;
    const user = res.body?.data?.user ?? null;
    const client = cookie ? createSessionClient(server.url, { cookie, expectedUserId: user?.id ?? null, origin: TEST_ORIGIN }) : null;
    return { res, cookie, user, client };
  }

  return { ...server, close: server.close, signInWith };
}
