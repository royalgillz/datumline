// In-process Groundline server with every real component on a copy of the
// default master-only seed, for the sub-slice 2h API tests of area A8
// (GET /api/bootstrap) and any later test that needs a seeded store behind
// the whole assembly.
//
// startSeededAppServer(options):
//   - store: a copy of masterSeed()'s data.json (seed-runner.js; the default
//     `npm run seed -- --master-only` store) and a byte copy of the
//     credentials.json the seed wrote beside it, both placed in a fresh
//     temporary directory by startTestServer (test-server.js conventions:
//     127.0.0.1, ephemeral port, seeded ULID randomness, shortened timings).
//     The cached seed itself is never written;
//   - components: `data`, the real `iam` built by
//     createIamComponent({ env: iamTestEnv() }) (IAM's test session secret),
//     and the real `mdata`, `sla`, `eval`, `recur` and `notif` register
//     modules (server/components/<key>.js; data-platform design, Component
//     registration), in the production order;
//   - clock: createManualClock('2026-10-08T16:00:00.000Z'), the seed's
//     default anchor, unless a clock start is given;
//   - jobs: `config.jobsEnabled` false (scheduling off; a test runs a job
//     with `runner.run`).
//
// The handle adds:
//   - signInAs(roleKey): POST /api/auth/login (session-client.js postLogin)
//     with the START-HERE.txt email and password of the seeded account of
//     that role key (`administrator`, `qas`, `qa_lead`, `ops_personnel`,
//     `ops_lead`, `program_director`); resolves to
//     `{ res, cookie, user, client, account }` and throws unless the sign-in
//     answers 200 with a session cookie;
//   - anonymous({ expectedUserId }): a session client with no cookie;
//   - openEvents(session): GET /api/events with the session cookie and
//     `expectedUserId`, as the browser opens it (sse-client.js);
//   - bootstrap(session): GET /api/bootstrap as that session;
//   - records(collection): the committed records of a collection, stored order.
//
// Final location: tests/helpers/server/seeded-server.js (imports below are
// relative to that location).
//
// Test data only: the seeded store and its accounts are synthetic, and the
// passwords are the fictional ones in START-HERE.txt.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { register as registerMdata } from '../../../server/components/mdata.js';
import { register as registerSla } from '../../../server/components/sla.js';
import { register as registerEval } from '../../../server/components/eval.js';
import { register as registerRecur } from '../../../server/components/recur.js';
import { register as registerNotif } from '../../../server/components/notif.js';

import { iamTestEnv } from './iam-test-server.js';
import { ANCHOR_ISO, masterSeed, SEED_ACCOUNTS } from './seed-runner.js';
import { createSessionClient, postLogin, sessionCookieFrom } from './session-client.js';
import { openEventStream } from './sse-client.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

/** The manual clock's default start: the seed's default anchor (seed-runner.js ANCHOR_ISO). */
export const SEEDED_SERVER_START_ISO = '2026-10-08T16:00:00.000Z';

/** The seed's default anchor as stored, re-exported for the tests that use this helper. */
export { ANCHOR_ISO };

/** The seeded role keys, in START-HERE.txt order. */
export const SEEDED_ROLE_KEYS = Object.freeze(SEED_ACCOUNTS.map((account) => account.role));

/** The seeded accounts keyed by role key: `{ email, password, role, programCodes }`. */
export const SEEDED_LOGINS = Object.freeze(Object.fromEntries(SEED_ACCOUNTS.map((account) => [account.role, account])));

/**
 * The full component assembly, in the production order: `data`, the real
 * IAM on the test environment, then MDATA, SLA, EVAL, RECUR and NOTIF.
 * @param {{ env?: object, extra?: object[] }} [options]
 */
export function seededAppComponents({ env, extra = [] } = {}) {
  return [
    dataComponent,
    createIamComponent({ env: iamTestEnv(env) }),
    { key: 'mdata', register: registerMdata },
    { key: 'sla', register: registerSla },
    { key: 'eval', register: registerEval },
    { key: 'recur', register: registerRecur },
    { key: 'notif', register: registerNotif },
    ...extra,
  ];
}

/**
 * Starts the whole assembly on a copy of a seed run's store and credentials.
 * @param {{ run?: object, clockIso?: string, env?: object, extra?: object[], timings?: object }} [options]
 *   run: a seed run (seed-runner.js masterSeed or fullSeed; default masterSeed());
 *   clockIso: the manual clock's start (default SEEDED_SERVER_START_ISO);
 *   extra: test components assembled after the production ones;
 *   timings: createServer timings (default the shortened TEST_TIMINGS).
 */
export async function startSeededAppServer({ run, clockIso = SEEDED_SERVER_START_ISO, env, extra, timings } = {}) {
  const seed = run ?? (await masterSeed());
  const credentials = typeof seed.credentialsText === 'string' ? seed.credentialsText : structuredClone(seed.credentials);
  const server = await startTestServer({
    components: seededAppComponents({ env, extra }),
    clock: createManualClock(clockIso),
    store: structuredClone(seed.document),
    siblingFiles: { 'credentials.json': credentials },
    config: { jobsEnabled: false },
    timings,
  });

  async function signInAs(roleKey) {
    const account = SEEDED_LOGINS[roleKey];
    if (!account) throw new Error(`No seeded account with role key ${roleKey}. Use one of ${SEEDED_ROLE_KEYS.join(', ')}.`);
    const res = await postLogin(server, { email: account.email, password: account.password, origin: TEST_ORIGIN });
    if (res.status !== 200) throw new Error(`Sign-in as ${account.email} answered ${res.status}: ${res.text}`);
    const cookie = sessionCookieFrom(res.headers);
    if (!cookie) throw new Error(`Sign-in as ${account.email} set no session cookie.`);
    const user = res.body?.data?.user ?? null;
    const client = createSessionClient(server.url, { cookie, expectedUserId: user?.id ?? null, origin: TEST_ORIGIN });
    return { res, cookie, user, client, account };
  }

  return {
    ...server,
    close: server.close,
    seed,
    signInAs,
    /** A session client with no cookie, optionally sending an expected user. */
    anonymous({ expectedUserId = null } = {}) {
      return createSessionClient(server.url, { cookie: null, expectedUserId, origin: TEST_ORIGIN });
    },
    /** Opens GET /api/events for a signed-in session (cookie plus expectedUserId). */
    openEvents(session) {
      const query = `?expectedUserId=${encodeURIComponent(session.user.id)}`;
      return openEventStream(`${server.url}/api/events${query}`, { headers: { Cookie: session.cookie } });
    },
    /** GET /api/bootstrap as a signed-in session. */
    bootstrap(session) {
      return session.client.get('/api/bootstrap');
    },
    /** Every committed record of a collection, in stored order. */
    records(collection) {
      return server.repo.list(collection, {});
    },
  };
}
