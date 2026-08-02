// @vitest-environment node
//
// Slice-2 backlog, adversarial check (sub-slice 3a, area A1): specs whose code
// shipped in sub-slices 2b and 2e with green citing tests, checked again
// against the whole production assembly before slice 3 builds its read paths
// on them. Each test asserts only what the existing citing tests left open:
//   - the session pipeline (DATA-CHECK-003, DATA-CHECK-004, DATA-CHECK-005,
//     DATA-ERR-010) on the slice-3 read paths of the full assembly, not on a
//     probe route: bootstrap, the evaluation list and record, notifications
//     and their summary and markAllRead, My Work, records search, Care
//     Navigators, audit events, SLA reads, recurrence cases and the event
//     stream opened the way the browser opens it;
//   - the Actor rebuilt inside the writer (DATA-CHECK-013, DATA-CHECK-014) on
//     a real production action (careNavigators.deactivate), not a fixture;
//   - 429 RATE_LIMITED (DATA-ERR-022): `details.retryAfterSec` and the
//     `Retry-After` header agree and both count down with the server clock;
//   - credentials and sessions stay out of data.json (DATA-STORE-009),
//     checked against the live sessions.json and credentials.json;
//   - iam.prune (DATA-JOB-025) runs from the 60-minute interval the runner
//     schedules when scheduling is on;
//   - IAM-VIS-043 for the QAS, QA Lead, Operational Lead and Program Director
//     subscribers (the existing tests cover Operational Personnel and a QAS
//     newly gaining a Care Navigator) and its recurrence-case half;
//   - IAM-VIS-048 through SLA's reads, the live refs, GET /api/changes and
//     the bootstrap together;
//   - EVAL-CHECK-015, EVAL-COUNT-011 and EVAL-IFACE-009 with the real RECUR
//     and NOTIF components (the existing tests use recording stubs).
//
// Servers:
//   - the seeded store: startSeededAppServer (seeded-server.js) on the
//     master-only seed, and the same assembly through startTestServer where a
//     test needs a longer writer wait or scheduling on;
//   - the EVAL_MASTER store with the production assembly (data, IAM, MDATA,
//     SLA, EVAL, RECUR, NOTIF): startNotifServer (notif-eval-server.js).
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Check order; Actor inside the writer; Endpoint style success bodies;
// Live updates; Job runner), docs/intent/identity-access/identity-access-design.md
// (Request Pipeline and Session Checks; Care Navigators for the other scoped
// roles; Derived refs mechanism; Rate limiting), docs/intent/sla/sla-design.md
// (Read Access) and docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Action Processing; Counting Rule; Interfaces with Other Components).
//
// Readings used where the designs leave a detail to the test:
//   - IAM-VIS-043, evaluation half: "an evaluation commit changes the result
//     for these roles only when a Care Navigator has since moved out of the
//     reader's programs" (identity-access design). A Care Navigator assigned
//     to HAVEN is named on a never-submitted HAVEN draft, then moved to OTHER
//     only; the draft's save to another Care Navigator leaves no HAVEN
//     evaluation or case naming it, so canSee turns false and each subscriber
//     of the four roles receives `revoked`. The program-scope rule counts an
//     evaluation in the reader's program scope (master-data design, Care
//     Navigator visibility), a draft included.
//   - IAM-VIS-043, recurrence-case half: through a real action every case is
//     opened by an evaluation that also names its Care Navigator, and no
//     system commit (recurrence.reconcile included) can open a case without
//     one: RECUR's commit check refuses a case whose occurrences are not
//     counted evaluations of its program naming its Care Navigator
//     (recurrence_inv_2), and EVAL refuses a draft save naming a Care
//     Navigator outside the program. A valid store therefore never makes a
//     Care Navigator newly visible to these roles through a case alone, so
//     the case half is checked on IAM's derived ref source itself
//     (`derivedCareNavigatorRefs(actor, entry, view)`, the function the live
//     hub and GET /api/changes apply) with a change log entry holding only a
//     recurrence case commit.
//   - DATA-JOB-025: the interval callbacks the runner hands to setInterval
//     with 3,600,000 ms are called directly, so the test does not wait an hour.
//
// Final location: tests/api/platform/slice2-backlog-checks.test.js (imports
// below are relative to that location).
//
// Test data only: every account, Care Navigator and MRN is fictional.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { buildActor } from '../../../server/iam/actor.js';
import { derivedCareNavigatorRefs } from '../../../server/iam/visibility.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { havenContent } from '../../helpers/server/eval-pipeline-server.js';
import { IAM_TEST_PASSWORD } from '../../helpers/server/iam-test-server.js';
import { createDraft, highContent, prepareNotifEvalStore, startNotifServer, TEXTS } from '../../helpers/server/notif-eval-server.js';
import { masterSeed, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { SEEDED_LOGINS, SEEDED_SERVER_START_ISO, seededAppComponents, startSeededAppServer } from '../../helpers/server/seeded-server.js';
import { createSessionClient, EXPECTED_USER_HEADER, postLogin, SESSION_COOKIE_NAME, signIn } from '../../helpers/server/session-client.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers, startTestServer, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { TEST_TIMINGS } from '../../helpers/server/timings.js';

const HEADER_FIELD = 'header.X-Groundline-Expected-User';
const EVENT_WAIT_MS = 5000;
const LONG = 60_000;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }), requestId: null });
const SLOW_WRITER_TIMINGS = Object.freeze({ ...TEST_TIMINGS, writerWaitLimitMs: 5000 });
const QUEUE_SETTLE_MS = 150;
/** An evaluation ID no store holds (EV- prefix, valid ULID characters). */
const UNKNOWN_EVALUATION_ID = 'EV-01K0000000000000000000ZZZZ';
/** A notification ID no store holds, for the markAllRead watermark. */
const UNKNOWN_NOTIFICATION_ID = 'NTF-01K0000000000000000000ZZZZ';
const DEACTIVATE_REASON = 'Moved to another contact center team.';
const CASE_NOTE = 'Targeted coaching session held with the Care Navigator.';
/** The RF-03 selection (red_flag, medium). */
const RF03_SELECTION = Object.freeze({ evidenceTimestamp: '05:45', comment: 'The promised callback was not booked before the call ended.' });

/**
 * The read paths slice 3 builds on, plus the slice-3 markAllRead write, each
 * sent by a session client. Paths not yet routed still pass the session and
 * expected-user checks first (data-platform design, Check order).
 */
const SLICE3_PATHS = Object.freeze([
  ['GET /api/bootstrap', (c) => c.get('/api/bootstrap')],
  ['GET /api/evaluations', (c) => c.get('/api/evaluations')],
  ['GET /api/evaluations/:id', (c) => c.get(`/api/evaluations/${UNKNOWN_EVALUATION_ID}`)],
  ['GET /api/notifications', (c) => c.get('/api/notifications')],
  ['POST /api/notifications/queries/summary', (c) => c.query('notifications', 'summary', {})],
  ['POST /api/notifications/actions/markAllRead', (c) => c.bulk('notifications', 'markAllRead', { upToNotificationId: UNKNOWN_NOTIFICATION_ID })],
  ['POST /api/work-items/queries/myWork', (c) => c.query('workItems', 'myWork', {})],
  ['POST /api/search/queries/records', (c) => c.query('search', 'records', { q: 'Lee' })],
  ['GET /api/care-navigators', (c) => c.get('/api/care-navigators')],
  ['GET /api/audit-events', (c) => c.get('/api/audit-events')],
  ['GET /api/breach-categories', (c) => c.get('/api/breach-categories')],
  ['GET /api/sla-attempts', (c) => c.get('/api/sla-attempts')],
  ['GET /api/recurrence-cases', (c) => c.get('/api/recurrence-cases')],
]);

let seed;
const openStreams = [];

beforeAll(async () => {
  seed = await masterSeed();
}, SEED_HOOK_TIMEOUT_MS);

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  vi.restoreAllMocks();
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Shared steps

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Opens GET /api/events with a session cookie and an optional expectedUserId (null sends none). */
async function openEvents(url, cookie, expectedUserId, headers = {}) {
  const query = expectedUserId == null ? '' : `?expectedUserId=${encodeURIComponent(expectedUserId)}`;
  const stream = await openEventStream(`${url}/api/events${query}`, { headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });
  openStreams.push(stream);
  return stream;
}

/** The response of an opened event stream in the shape expectErrorEnvelope reads. */
function streamResponse(stream) {
  return { status: stream.response.status, headers: stream.response.headers, body: stream.response.body };
}

function expectUnauthenticated(res, reason, label) {
  expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(401);
  expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', fields: {}, details: { reason }, exactDetails: true });
}

/**
 * The seeded production assembly through startTestServer, for the tests that
 * need options startSeededAppServer does not take (writer wait, scheduling).
 */
async function startSeededAssembly({ timings = TEST_TIMINGS, jobsEnabled = false } = {}) {
  const credentials = typeof seed.credentialsText === 'string' ? seed.credentialsText : structuredClone(seed.credentials);
  const server = await startTestServer({
    components: seededAppComponents(),
    clock: createManualClock(SEEDED_SERVER_START_ISO),
    store: structuredClone(seed.document),
    siblingFiles: { 'credentials.json': credentials },
    config: { jobsEnabled },
    timings,
  });
  async function signInAs(roleKey) {
    const account = SEEDED_LOGINS[roleKey];
    return signIn(server, { email: account.email, password: account.password, origin: TEST_ORIGIN });
  }
  return { ...server, signInAs };
}

/** Commits `change(user)` as the next version of one user record in a system transaction. */
async function updateUser(tx, userId, change) {
  const current = await tx.get('users', userId);
  if (!current) throw new Error(`No user ${userId} in the store.`);
  await tx.update('users', userId, change(structuredClone(current)));
  await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: userId, programCode: null, details: {} });
}

function changeUserNow(server, userId, change) {
  return server.repo.transact((tx) => updateUser(tx, userId, change), SYSTEM_TX);
}

/**
 * Holds the writer with a transaction that waits on a gate, sends `send()`
 * (it passes the session checks against the committed user record and queues
 * behind the hold), then opens the gate: the hold commits the user change and
 * the queued request runs next, reading the changed user through `tx`.
 */
async function sendWhileUserChanges(server, userId, change, send) {
  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  let started = false;
  const held = server.repo.transact(
    async (tx) => {
      started = true;
      await gate;
      await updateUser(tx, userId, change);
    },
    { ...SYSTEM_TX, actor: { system: true, jobName: 'test.hold' } },
  );
  const until = Date.now() + 2000;
  while (!started) {
    if (Date.now() > until) throw new Error('The test could not acquire the writer.');
    await sleep(5);
  }
  const pending = send();
  await sleep(QUEUE_SETTLE_MS);
  open();
  await held;
  return pending;
}

/** The first active, non-deleted Care Navigator of the store. */
function activeCareNavigator(server) {
  const record = server.repo.list('careNavigators', {}).find((cn) => cn.status === 'active' && !cn.deleted);
  if (!record) throw new Error('The seeded store holds no active Care Navigator.');
  return record;
}

/** id -> version of every record of a collection. */
function versionsOf(server, collection) {
  return new Map(server.repo.list(collection, { includeDeleted: true }).map((r) => [r.id, r.version]));
}

function sortRefs(refs) {
  return [...refs].sort((a, b) => `${a.collection}/${a.id}`.localeCompare(`${b.collection}/${b.id}`));
}

/** The refs `{ collection, id, version }` of the records of `collection` created and changed since `before`. */
function diffRefs(server, collection, before) {
  const created = [];
  const changed = [];
  for (const record of server.repo.list(collection, { includeDeleted: true })) {
    const ref = { collection, id: record.id, version: record.version };
    if (!before.has(record.id)) created.push(ref);
    else if (before.get(record.id) !== record.version) changed.push(ref);
  }
  return { created: sortRefs(created), changed: sortRefs(changed) };
}

function refsOf(list, collection) {
  return sortRefs((list ?? []).filter((ref) => ref.collection === collection).map(({ collection: c, id, version }) => ({ collection: c, id, version })));
}

// ---------------------------------------------------------------------------
describe('expected-user check on the slice-3 read paths of the seeded assembly', () => {
  // @spec DATA-CHECK-003
  it('answers 422 VALIDATION_FAILED with exactly fields["header.X-Groundline-Expected-User"] on every slice-3 path when a signed-in request omits the header', async () => {
    const server = await startSeededAppServer({ run: seed });
    for (const roleKey of ['qas', 'administrator']) {
      const session = await server.signInAs(roleKey);
      const bare = session.client.expecting(null);
      for (const [label, send] of SLICE3_PATHS) {
        const res = await send(bare);
        expect(res.status, `${roleKey} ${label}: ${res.text}`).toBe(422);
        expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: [HEADER_FIELD] });
      }
      // The refusals ended nothing: the same session still reads.
      expect((await session.client.get('/api/bootstrap')).status).toBe(200);
    }
  }, LONG);

  // @spec DATA-CHECK-003
  it('exempts GET /api/auth/me and GET /api/events from the header and nothing else', async () => {
    const server = await startSeededAppServer({ run: seed });
    const session = await server.signInAs('qas');
    const me = await session.client.expecting(null).get('/api/auth/me');
    expect(me.status, me.text).toBe(200);
    expect(me.body.data.user.id).toBe(session.user.id);
    const stream = await openEvents(server.url, session.cookie, session.user.id);
    expect(stream.response.status).toBe(200);
    // The logout and activity routes are session routes like any other.
    const bare = session.client.expecting(null);
    for (const [method, routePath] of [['POST', '/api/auth/activity'], ['POST', '/api/auth/logout']]) {
      expectErrorEnvelope(await bare.raw(method, routePath, { body: {} }), { status: 422, code: 'VALIDATION_FAILED', fields: [HEADER_FIELD] });
    }
  }, LONG);
});

describe('expectedUserId on the event stream of the seeded assembly', () => {
  // @spec DATA-CHECK-004
  it('answers GET /api/events without expectedUserId with 422 VALIDATION_FAILED at exactly fields.expectedUserId, as JSON and not as a stream', async () => {
    const server = await startSeededAppServer({ run: seed });
    for (const roleKey of ['qas', 'ops_personnel', 'administrator']) {
      const session = await server.signInAs(roleKey);
      const stream = await openEvents(server.url, session.cookie, null);
      expect(stream.response.headers['content-type'] ?? '').not.toMatch(/text\/event-stream/);
      expectErrorEnvelope(streamResponse(stream), { status: 422, code: 'VALIDATION_FAILED', fields: ['expectedUserId'] });
    }
  }, LONG);

  // @spec DATA-CHECK-004
  it('does not take the expected user of GET /api/events from the header, so a matching header still answers 422 at fields.expectedUserId', async () => {
    const server = await startSeededAppServer({ run: seed });
    const session = await server.signInAs('qa_lead');
    const stream = await openEvents(server.url, session.cookie, null, { [EXPECTED_USER_HEADER]: session.user.id });
    expectErrorEnvelope(streamResponse(stream), { status: 422, code: 'VALIDATION_FAILED', fields: ['expectedUserId'] });
    // The session survives and the stream opens once the query carries it.
    const ok = await openEvents(server.url, session.cookie, session.user.id);
    expect(ok.response.status).toBe(200);
  }, LONG);
});

describe('a different expected user on the slice-3 read paths of the seeded assembly', () => {
  // @spec DATA-CHECK-005
  it('answers 409 SESSION_USER_CHANGED with details.sessionUser on every slice-3 path and on the event stream when the expected user is another user', async () => {
    const server = await startSeededAppServer({ run: seed });
    const lead = await server.signInAs('qa_lead');
    // The newest sign-in in this browser is the QAS; a tab still expects the QA Lead.
    const qas = await server.signInAs('qas');
    const sessionUser = { id: qas.user.id, name: qas.user.name, role: 'qas' };
    const staleTab = qas.client.expecting(lead.user.id);
    for (const [label, send] of SLICE3_PATHS) {
      const res = await send(staleTab);
      expect(res.status, `${label}: ${res.text}`).toBe(409);
      expectErrorEnvelope(res, { status: 409, code: 'SESSION_USER_CHANGED', fields: {}, details: { sessionUser }, exactDetails: true });
    }
    const stream = await openEvents(server.url, qas.cookie, lead.user.id);
    expectErrorEnvelope(streamResponse(stream), { status: 409, code: 'SESSION_USER_CHANGED', fields: {}, details: { sessionUser }, exactDetails: true });
    // The mismatch ended nothing.
    expect((await qas.client.get('/api/bootstrap')).status).toBe(200);
  }, LONG);
});

describe('requests without a valid session on the slice-3 read paths of the seeded assembly', () => {
  // @spec DATA-ERR-010
  it('answers 401 UNAUTHENTICATED with reason missing on every slice-3 path and on the event stream without a cookie or with an unknown cookie', async () => {
    const server = await startSeededAppServer({ run: seed });
    const qas = await server.signInAs('qas');
    const noCookie = createSessionClient(server.url, { cookie: null, expectedUserId: qas.user.id, origin: TEST_ORIGIN });
    const unknownCookie = createSessionClient(server.url, { cookie: `${SESSION_COOKIE_NAME}=s%3Anot-a-session.bad-signature`, expectedUserId: qas.user.id, origin: TEST_ORIGIN });
    for (const [clientLabel, client] of [['no cookie', noCookie], ['unknown cookie', unknownCookie]]) {
      for (const [label, send] of SLICE3_PATHS) expectUnauthenticated(await send(client), 'missing', `${clientLabel} ${label}`);
    }
    const stream = await openEvents(server.url, null, qas.user.id);
    expectUnauthenticated(streamResponse(stream), 'missing', 'GET /api/events without a cookie');
  }, LONG);

  // @spec DATA-ERR-010
  it('answers 401 UNAUTHENTICATED with reason expired once the absolute deadline passed', async () => {
    const server = await startSeededAppServer({ run: seed });
    const session = await server.signInAs('qa_lead');
    expect((await session.client.get('/api/evaluations')).status).not.toBe(401);
    server.clock.advance(8 * HOUR_MS + 1000);
    expectUnauthenticated(await session.client.get('/api/evaluations'), 'expired', 'GET /api/evaluations after 8 hours');
  }, LONG);

  // @spec DATA-ERR-010
  it('answers 401 UNAUTHENTICATED with reason idle_expired once the idle deadline passed', async () => {
    const server = await startSeededAppServer({ run: seed, env: { GL_IDLE_TIMEOUT_MINUTES: '30' } });
    const session = await server.signInAs('ops_lead');
    expect((await session.client.query('workItems', 'myWork', {})).status).not.toBe(401);
    server.clock.advance(31 * MINUTE_MS);
    expectUnauthenticated(await session.client.query('workItems', 'myWork', {}), 'idle_expired', 'myWork after 31 idle minutes');
  }, LONG);

  // @spec DATA-ERR-010
  it('answers 401 UNAUTHENTICATED with reason deactivated once the user record is inactive', async () => {
    const server = await startSeededAppServer({ run: seed });
    const admin = await server.signInAs('administrator');
    const director = await server.signInAs('program_director');
    expect((await director.client.get('/api/notifications')).status).not.toBe(401);
    await changeUserNow(server, director.user.id, (user) => ({
      ...user,
      status: 'inactive',
      deactivation: { atIso: server.clock.nowIso(), byUserId: admin.user.id, reason: DEACTIVATE_REASON },
    }));
    expectUnauthenticated(await director.client.get('/api/notifications'), 'deactivated', 'GET /api/notifications after deactivation');
  }, LONG);
});

describe('the Actor inside the writer on a production action', () => {
  // @spec DATA-CHECK-014, DATA-CHECK-013
  it('answers 401 UNAUTHENTICATED with reason deactivated and deactivates nothing when the Administrator became inactive while careNavigators.deactivate waited', async () => {
    const server = await startSeededAssembly({ timings: SLOW_WRITER_TIMINGS });
    const admin = await server.signInAs('administrator');
    const target = activeCareNavigator(server);

    const res = await sendWhileUserChanges(
      server,
      admin.user.id,
      (user) => ({ ...user, status: 'inactive', deactivation: { atIso: server.clock.nowIso(), byUserId: admin.user.id, reason: DEACTIVATE_REASON } }),
      () => admin.client.action('careNavigators', target.id, 'deactivate', { baseVersion: target.version, reason: DEACTIVATE_REASON }),
    );

    expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'deactivated' } });
    expect(server.repo.get('careNavigators', target.id)).toMatchObject({ status: 'active', version: target.version });
    expect(server.repo.list('auditEvents', {}).filter((e) => e.action === 'care_navigator.deactivated' && e.entityId === target.id)).toEqual([]);
  }, LONG);

  // @spec DATA-CHECK-014, DATA-CHECK-013
  it('answers 403 FORBIDDEN naming careNavigators.deactivate when the Administrator lost the role while the request waited', async () => {
    const server = await startSeededAssembly({ timings: SLOW_WRITER_TIMINGS });
    const admin = await server.signInAs('administrator');
    const target = activeCareNavigator(server);

    const res = await sendWhileUserChanges(
      server,
      admin.user.id,
      (user) => ({ ...user, role: 'qa_lead', programCodes: ['HAVEN'] }),
      () => admin.client.action('careNavigators', target.id, 'deactivate', { baseVersion: target.version, reason: DEACTIVATE_REASON }),
    );

    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'careNavigators.deactivate' } });
    expect(server.repo.get('careNavigators', target.id)).toMatchObject({ status: 'active', version: target.version });
  }, LONG);

  // @spec DATA-CHECK-013
  it('applies careNavigators.deactivate for a QA Lead who became an Administrator while the request waited, recording the rebuilt role', async () => {
    const server = await startSeededAssembly({ timings: SLOW_WRITER_TIMINGS });
    const lead = await server.signInAs('qa_lead');
    const target = activeCareNavigator(server);
    // Before the change the same request is refused for the QA Lead role.
    const refused = await lead.client.action('careNavigators', target.id, 'deactivate', { baseVersion: target.version, reason: DEACTIVATE_REASON });
    expectErrorEnvelope(refused, { status: 403, code: 'FORBIDDEN', details: { action: 'careNavigators.deactivate' } });

    const res = await sendWhileUserChanges(
      server,
      lead.user.id,
      (user) => ({ ...user, role: 'administrator', programCodes: [] }),
      () => lead.client.action('careNavigators', target.id, 'deactivate', { baseVersion: target.version, reason: DEACTIVATE_REASON }),
    );

    expect(res.status, res.text).toBe(200);
    expect(server.repo.get('careNavigators', target.id)).toMatchObject({ status: 'inactive', version: target.version + 1 });
    const event = server.repo.list('auditEvents', {}).find((e) => e.action === 'care_navigator.deactivated' && e.entityId === target.id);
    expect(event).toMatchObject({ actorUserId: lead.user.id, actorRole: 'administrator' });
  }, LONG);
});

describe('429 RATE_LIMITED on the seeded assembly', () => {
  // @spec DATA-ERR-022
  it('gives details.retryAfterSec and an equal Retry-After header, both counting down with the server clock', async () => {
    const server = await startSeededAppServer({ run: seed });
    const account = SEEDED_LOGINS.qas;
    const attempt = (password) => postLogin(server, { email: account.email, password, origin: TEST_ORIGIN });
    for (let i = 0; i < 10; i += 1) expect((await attempt('Not-The-Password-1!')).status).toBe(401);

    const limited = await attempt(account.password);
    expectErrorEnvelope(limited, { status: 429, code: 'RATE_LIMITED' });
    const first = limited.body.error.details.retryAfterSec;
    expect(Number.isInteger(first) && first > 0).toBe(true);
    expect(limited.headers['retry-after']).toBe(String(first));

    server.clock.advance(10 * MINUTE_MS);
    const later = await attempt(account.password);
    expectErrorEnvelope(later, { status: 429, code: 'RATE_LIMITED' });
    const second = later.body.error.details.retryAfterSec;
    expect(second).toBe(first - 600);
    expect(later.headers['retry-after']).toBe(String(second));
  }, LONG);
});

describe('credentials and sessions stay out of the store document', () => {
  // @spec DATA-STORE-009
  it('writes no session ID, session hash, password hash or credential key into data.json while sessions.json and credentials.json hold them', async () => {
    const server = await startSeededAppServer({ run: seed });
    const sessions = [];
    for (const roleKey of Object.keys(SEEDED_LOGINS)) sessions.push(await server.signInAs(roleKey));
    // A committed write after the sign-ins, so data.json is the file as written now.
    const admin = sessions.find((s) => s.user.role === 'administrator');
    const target = activeCareNavigator(server);
    const res = await admin.client.action('careNavigators', target.id, 'deactivate', { baseVersion: target.version, reason: DEACTIVATE_REASON });
    expect(res.status, res.text).toBe(200);

    const dataText = await readFile(server.dataPath, 'utf8');
    const sessionsFile = JSON.parse(await readFile(path.join(server.dir, 'sessions.json'), 'utf8'));
    const credentialsText = await readFile(path.join(server.dir, 'credentials.json'), 'utf8');
    const sidHashes = Object.keys(sessionsFile.sessions ?? {});
    const passwordHashes = credentialsText.match(/\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}/g) ?? [];
    expect(sidHashes.length).toBeGreaterThanOrEqual(sessions.length);
    expect(passwordHashes.length).toBeGreaterThan(0);

    const rawSessionIds = sessions.map((s) => {
      const value = decodeURIComponent(s.cookie.slice(SESSION_COOKIE_NAME.length + 1));
      return value.startsWith('s:') ? value.slice(2, value.lastIndexOf('.')) : value;
    });
    for (const secret of [...sidHashes, ...rawSessionIds, ...passwordHashes]) {
      expect(dataText.includes(secret), `data.json holds ${secret.slice(0, 12)}...`).toBe(false);
    }
    expect(dataText).not.toMatch(/\$2[aby]\$\d\d\$/);
    const document = JSON.parse(dataText);
    for (const key of ['credentials', 'sessions', 'identities', 'tokens', 'signIns']) expect(Object.keys(document)).not.toContain(key);
  }, LONG);
});

describe('iam.prune on the runner schedule', () => {
  // @spec DATA-JOB-025
  it('runs iam.prune from the 60-minute interval the runner schedules when scheduling is on', async () => {
    const intervals = [];
    const realSetInterval = globalThis.setInterval;
    vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...args) => {
      intervals.push({ fn, ms });
      return realSetInterval(fn, ms, ...args);
    });
    const server = await startSeededAssembly({ jobsEnabled: true });

    const settled = async (expectedRuns) => {
      const until = Date.now() + 10_000;
      for (;;) {
        const status = server.runner.status('iam.prune');
        if (status && status.runs >= expectedRuns && status.lastFinishedAtIso !== null) return status;
        if (Date.now() > until) throw new Error(`iam.prune did not reach ${expectedRuns} runs: ${JSON.stringify(status)}`);
        await sleep(20);
      }
    };
    // The startup run first.
    const afterStartup = await settled(1);
    const hourly = intervals.filter((entry) => entry.ms === HOUR_MS);
    expect(hourly.length).toBeGreaterThanOrEqual(1);

    for (const entry of hourly) entry.fn();
    const afterTick = await settled(afterStartup.runs + 1);
    expect(afterTick.runs).toBe(afterStartup.runs + 1);
  }, LONG);
});

describe('derived Care Navigator refs for the QAS, QA Lead, Operational Lead and Program Director', () => {
  let prepared;

  beforeAll(async () => {
    prepared = await prepareNotifEvalStore();
  }, 120_000);

  /** Moves a Care Navigator to the given programs in a system commit. */
  async function moveCareNavigator(h, careNavigatorId, programCodes) {
    await h.repo.transact(async (tx) => {
      const current = await tx.get('careNavigators', careNavigatorId);
      await tx.update('careNavigators', careNavigatorId, { ...structuredClone(current), programCodes });
      await tx.appendAudit({ action: 'care_navigator.updated', entityType: 'care_navigator', entityId: careNavigatorId, programCode: null, details: {} });
    }, SYSTEM_TX);
  }

  /** Renames the `unset` account (a users record every subscriber sees); resolves to its storeRev. */
  async function commitMarker(h) {
    const id = h.accounts.unset.id;
    const { commit } = await h.repo.transact((tx) => updateUser(tx, id, (user) => ({ ...user, name: `${user.name} M${user.version}` })), SYSTEM_TX);
    return commit.storeRev;
  }

  async function streamFor(h, key) {
    const session = await h.session(key);
    const stream = await openEvents(h.url, session.cookie, session.user.id);
    expect(stream.response.status).toBe(200);
    return stream;
  }

  function careNavigatorRefs(stream, careNavigatorId) {
    return stream.events
      .filter((e) => e.event === 'change')
      .flatMap((e) => e.data.changes)
      .filter((c) => c.collection === 'careNavigators' && c.id === careNavigatorId);
  }

  // @spec IAM-VIS-043
  it('sends each of the four roles a revoked ref when a HAVEN draft stops naming a Care Navigator that has since moved out of HAVEN, and the Administrator and Operational Personnel nothing', async () => {
    const h = await startNotifServer({ document: prepared.document });
    const { fixture } = prepared;
    const moved = fixture.careNavigators.jordanA.id;
    const draftId = await createDraft(h, fixture, { content: highContent(fixture, { careNavigatorId: moved }) });
    await moveCareNavigator(h, moved, ['OTHER']);

    const keys = ['qas', 'qaLead', 'opsLead', 'director'];
    const streams = Object.fromEntries(await Promise.all(keys.map(async (key) => [key, await streamFor(h, key)])));
    const bystanders = { admin: await streamFor(h, 'admin'), opsPersonnel: await streamFor(h, 'opsPersonnel') };

    h.advance(MINUTE_MS);
    const res = await h.act('qas', draftId, 'update', { content: { careNavigatorId: fixture.careNavigators.avery.id } });
    expect(res.status, res.text).toBe(200);
    const commitRev = res.body.meta.storeRev;

    for (const key of keys) {
      const event = await streams[key].waitFor((e) => e.event === 'change' && e.data.storeRev === commitRev, EVENT_WAIT_MS);
      const refs = event.data.changes.filter((c) => c.collection === 'careNavigators' && c.id === moved);
      expect({ key, refs }).toEqual({ key, refs: [{ collection: 'careNavigators', id: moved, op: 'revoked' }] });
    }
    const markerRev = await commitMarker(h);
    for (const [key, stream] of Object.entries(bystanders)) {
      await stream.waitFor((e) => e.event === 'change' && e.data.storeRev === markerRev, EVENT_WAIT_MS);
      expect({ key, refs: careNavigatorRefs(stream, moved) }).toEqual({ key, refs: [] });
    }
  }, LONG);

  // @spec IAM-VIS-043
  it('gives the same revoked ref through GET /api/changes for the QA Lead, Operational Lead and Program Director', async () => {
    const h = await startNotifServer({ document: prepared.document });
    const { fixture } = prepared;
    const moved = fixture.careNavigators.jordanB.id;
    const draftId = await createDraft(h, fixture, { content: highContent(fixture, { careNavigatorId: moved }) });
    await moveCareNavigator(h, moved, ['OTHER']);
    const sinceRev = h.repo.storeRev();
    const epoch = h.repo.storeEpoch();

    h.advance(MINUTE_MS);
    const res = await h.act('qas', draftId, 'update', { content: { careNavigatorId: fixture.careNavigators.avery.id } });
    expect(res.status, res.text).toBe(200);

    for (const key of ['qaLead', 'opsLead', 'director']) {
      const read = await (await h.as(key)).get(`/api/changes?epoch=${encodeURIComponent(epoch)}&sinceRev=${sinceRev}`);
      expect(read.status, read.text).toBe(200);
      const refs = read.body.data.changes.filter((c) => c.collection === 'careNavigators' && c.id === moved);
      expect({ key, refs: refs.map(({ collection, id, op }) => ({ collection, id, op })) }).toEqual({ key, refs: [{ collection: 'careNavigators', id: moved, op: 'revoked' }] });
    }
  }, LONG);

  // @spec IAM-VIS-043
  it('sends each of the four roles a change ref for a Care Navigator outside their programs once a commit names it on a recurrence case in their program', () => {
    const outside = { id: 'CN-01K00000000000000000000043', version: 3, name: 'Robin Elsewhere', programCodes: ['OTHER'], status: 'active', deleted: null };
    const recurrenceCase = { id: 'RC-01K00000000000000000000043', version: 1, programCode: 'HAVEN', careNavigatorId: outside.id, flagCode: 'RF-02', status: 'open' };
    const store = { careNavigators: [outside], evaluations: [], recurrenceCases: [recurrenceCase] };
    // The store view as the live hub reads it after the commit.
    const view = {
      get: (collection, id) => (store[collection] ?? []).find((r) => r.id === id),
      list: (collection, query = {}) => {
        const wanted = query.programCode == null ? null : [].concat(query.programCode);
        return (store[collection] ?? []).filter((r) => wanted === null || wanted.includes(r.programCode));
      },
    };
    const entry = { storeRev: 77, changes: [{ collection: 'recurrenceCases', id: recurrenceCase.id, version: 1, op: 'created', programCode: 'HAVEN', before: null, after: recurrenceCase }] };

    for (const role of ['qas', 'qa_lead', 'ops_lead', 'program_director']) {
      const actor = buildActor({ id: `USR-${role}`, role, programCodes: ['HAVEN'] }, { sessionId: null, provider: null });
      const refs = derivedCareNavigatorRefs(actor, entry, view);
      expect({ role, refs }).toEqual({ role, refs: [{ collection: 'careNavigators', id: outside.id, version: outside.version, op: 'updated' }] });
    }
    // A reader of OTHER already sees the Care Navigator: no ref.
    const otherLead = buildActor({ id: 'USR-other-lead', role: 'qa_lead', programCodes: ['OTHER'] }, { sessionId: null, provider: null });
    expect(derivedCareNavigatorRefs(otherLead, entry, view)).toEqual([]);
  });

  // @spec IAM-VIS-043
  it('revokes the old Care Navigator and adds the new one when a commit changes a case careNavigatorId', () => {
    const oldCn = { id: 'CN-01K0000000000000000000043A', version: 2, name: 'Robin Before', programCodes: ['OTHER'], status: 'active', deleted: null };
    const newCn = { id: 'CN-01K0000000000000000000043B', version: 5, name: 'Sam After', programCodes: ['OTHER'], status: 'active', deleted: null };
    const caseBefore = { id: 'RC-01K0000000000000000000043C', version: 1, programCode: 'HAVEN', careNavigatorId: oldCn.id, flagCode: 'RF-02', status: 'open' };
    const caseAfter = { ...caseBefore, version: 2, careNavigatorId: newCn.id };
    const store = { careNavigators: [oldCn, newCn], evaluations: [], recurrenceCases: [caseAfter] };
    const view = {
      get: (collection, id) => (store[collection] ?? []).find((r) => r.id === id),
      list: (collection, query = {}) => {
        const wanted = query.programCode == null ? null : [].concat(query.programCode);
        return (store[collection] ?? []).filter((r) => wanted === null || wanted.includes(r.programCode));
      },
    };
    const entry = { storeRev: 78, changes: [{ collection: 'recurrenceCases', id: caseAfter.id, version: 2, op: 'updated', programCode: 'HAVEN', before: caseBefore, after: caseAfter }] };
    const byId = (refs) => [...refs].sort((a, b) => a.id.localeCompare(b.id));

    for (const role of ['qas', 'qa_lead', 'ops_lead', 'program_director']) {
      const actor = buildActor({ id: `USR-${role}`, role, programCodes: ['HAVEN'] }, { sessionId: null, provider: null });
      expect({ role, refs: byId(derivedCareNavigatorRefs(actor, entry, view)) }).toEqual({
        role,
        refs: byId([
          { collection: 'careNavigators', id: oldCn.id, op: 'revoked' },
          { collection: 'careNavigators', id: newCn.id, version: newCn.version, op: 'updated' },
        ]),
      });
    }
    const otherLead = buildActor({ id: 'USR-other-lead', role: 'qa_lead', programCodes: ['OTHER'] }, { sessionId: null, provider: null });
    expect(derivedCareNavigatorRefs(otherLead, entry, view)).toEqual([]);
    const admin = buildActor({ id: 'USR-admin', role: 'administrator', programCodes: [] }, { sessionId: null, provider: null });
    expect(derivedCareNavigatorRefs(admin, entry, view)).toEqual([]);
  });
});

describe('SLA configuration hidden from QAS and Operational Personnel on every read path', () => {
  // @spec IAM-VIS-048
  it('keeps programSlaConfigs and a newly inactive breach category out of SLA reads, live refs, GET /api/changes and the bootstrap for QAS and Operational Personnel, while the QA Lead sees both', async () => {
    const server = await startSeededAppServer({ run: seed });
    const admin = await server.signInAs('administrator');
    const front = { qas: await server.signInAs('qas'), ops_personnel: await server.signInAs('ops_personnel') };
    const lead = await server.signInAs('qa_lead');
    const streams = {};
    for (const [key, session] of Object.entries(front)) streams[key] = await openEvents(server.url, session.cookie, session.user.id);
    const leadStream = await openEvents(server.url, lead.cookie, lead.user.id);

    const config = server.records('programSlaConfigs').find((c) => c.programCode === 'HAVEN');
    const category = server.records('breachCategories').find((c) => c.programCode === 'HAVEN' && c.active === true && c.kind === 'standard');
    expect(config).toBeTruthy();
    expect(category).toBeTruthy();
    const sinceRev = server.repo.storeRev();
    const epoch = server.repo.storeEpoch();

    const res = await admin.client.create('breachCategoryChangeSets', {
      programCode: 'HAVEN',
      baseCategoriesRevision: config.breachCategoriesRevision,
      operations: [{ op: 'deactivate', breachCategoryId: category.id }],
      requestReason: 'This category is no longer used by the HAVEN team.',
      activationLocal: null,
    });
    expect(res.status, res.text).toBe(201);
    const commitRev = res.body.meta.storeRev;
    expect(server.repo.get('breachCategories', category.id).active).toBe(false);

    // The QA Lead hears about both records (the check is not vacuous).
    const leadEvent = await leadStream.waitFor((e) => e.event === 'change' && e.data.storeRev === commitRev, EVENT_WAIT_MS);
    expect(leadEvent.data.changes.some((c) => c.collection === 'programSlaConfigs' && c.id === config.id && c.op === 'updated')).toBe(true);
    expect(leadEvent.data.changes.some((c) => c.collection === 'breachCategories' && c.id === category.id && c.op === 'updated')).toBe(true);

    for (const [key, session] of Object.entries(front)) {
      // Live refs: the category the role could see is revoked; the SLA configuration never appears.
      const event = await streams[key].waitFor((e) => e.event === 'change' && e.data.storeRev === commitRev, EVENT_WAIT_MS);
      expect({ key, ref: event.data.changes.find((c) => c.collection === 'breachCategories' && c.id === category.id) }).toEqual({
        key,
        ref: { collection: 'breachCategories', id: category.id, op: 'revoked' },
      });
      const allRefs = streams[key].events.filter((e) => e.event === 'change').flatMap((e) => e.data.changes);
      expect({ key, configRefs: allRefs.filter((c) => c.collection === 'programSlaConfigs') }).toEqual({ key, configRefs: [] });

      // GET /api/changes agrees with the stream.
      const changes = await session.client.get(`/api/changes?epoch=${encodeURIComponent(epoch)}&sinceRev=${sinceRev}`);
      expect(changes.status, changes.text).toBe(200);
      expect({ key, configRefs: changes.body.data.changes.filter((c) => c.collection === 'programSlaConfigs') }).toEqual({ key, configRefs: [] });
      expect(changes.body.data.changes.filter((c) => c.collection === 'breachCategories' && c.id === category.id).map((c) => c.op)).toEqual(['revoked']);

      // SLA's reads.
      const configs = await session.client.get('/api/program-sla-configs');
      expect(configs.status, configs.text).toBe(200);
      expect({ key, data: configs.body.data }).toEqual({ key, data: [] });
      expectErrorEnvelope(await session.client.get(`/api/program-sla-configs/${encodeURIComponent(config.id)}`), { status: 404, code: 'NOT_FOUND' });
      const categories = await session.client.get('/api/breach-categories', { query: { programCode: 'HAVEN', includeInactive: 'true' } });
      expect(categories.status, categories.text).toBe(200);
      expect(categories.body.data.every((c) => c.active === true)).toBe(true);
      expect(categories.body.data.some((c) => c.id === category.id)).toBe(false);

      // The bootstrap.
      const boot = await server.bootstrap(session);
      expect(boot.status, boot.text).toBe(200);
      expect(Object.keys(boot.body.data)).not.toContain('programSlaConfigs');
      expect(boot.body.data.breachCategories.every((c) => c.active === true)).toBe(true);
      expect(boot.body.data.breachCategories.some((c) => c.id === category.id)).toBe(false);
    }

    // The QA Lead still reads the configuration and the inactive category.
    const leadConfigs = await lead.client.get('/api/program-sla-configs');
    expect(leadConfigs.body.data.map((c) => c.id)).toContain(config.id);
  }, LONG);
});

describe('evaluation actions with the real RECUR and NOTIF components', () => {
  let prepared;

  beforeAll(async () => {
    prepared = await prepareNotifEvalStore();
  }, 120_000);

  /** Every notification and recurrence case version, keyed by collection. */
  function snapshot(h) {
    return { notifications: versionsOf(h, 'notifications'), recurrenceCases: versionsOf(h, 'recurrenceCases') };
  }

  /** Asserts effects list exactly the notifications and recurrence cases the commit created and changed. */
  function expectEffectsCover(h, res, before) {
    for (const collection of ['notifications', 'recurrenceCases']) {
      const diff = diffRefs(h, collection, before[collection]);
      expect({ collection, created: refsOf(res.body.effects.created, collection) }).toEqual({ collection, created: diff.created });
      expect({ collection, changed: refsOf(res.body.effects.changed, collection) }).toEqual({ collection, changed: diff.changed });
    }
  }

  /** Asserts the action's `data` equals the single-record read for the same actor. */
  async function expectDataIsRecordRead(h, key, res, id) {
    const read = await (await h.as(key)).get(`/api/evaluations/${encodeURIComponent(id)}`);
    expect(read.status, read.text).toBe(200);
    expect(read.body.meta.storeRev).toBe(res.body.meta.storeRev);
    expect(res.body.data).toEqual(read.body.data);
  }

  /** Create with `submit: true` as the QAS, one minute after the last step; resolves to the raw response. */
  async function submitRaw(h, content) {
    h.advance(MINUTE_MS);
    const configRevision = await h.configRevision('HAVEN', 'qas');
    return h.create('qas', { programCode: 'HAVEN', content, submit: true, configRevision });
  }

  /** Submits two High RF-02 evaluations on Avery and closes the first; resolves to their IDs. */
  async function twoSubmittedOneClosed(h, fixture) {
    const ids = [];
    for (let i = 0; i < 2; i += 1) {
      const res = await submitRaw(h, highContent(fixture));
      expect(res.status, res.text).toBe(201);
      ids.push(res.body.data.id);
    }
    h.advance(MINUTE_MS);
    const closed = await h.act('qaLead', ids[0], 'closeNotEscalated', { comment: TEXTS.closeComment });
    expect(closed.status, closed.text).toBe(200);
    return ids;
  }

  // @spec EVAL-CHECK-015, EVAL-COUNT-011
  it('lists every notification and recurrence case a submission or a case-opening validation created or changed in effects, and passes RECUR the closeNotEscalated cause', async () => {
    const h = await startNotifServer({ document: prepared.document });
    const { fixture } = prepared;

    let before = snapshot(h);
    const first = await submitRaw(h, highContent(fixture));
    expect(first.status, first.text).toBe(201);
    expect(diffRefs(h, 'notifications', before.notifications).created.length).toBeGreaterThanOrEqual(1);
    expectEffectsCover(h, first, before);

    const second = await submitRaw(h, highContent(fixture));
    expect(second.status, second.text).toBe(201);
    const ids = [first.body.data.id, second.body.data.id];
    h.advance(MINUTE_MS);
    const closeFirst = await h.act('qaLead', ids[0], 'closeNotEscalated', { comment: TEXTS.closeComment });
    expect(closeFirst.status, closeFirst.text).toBe(200);

    before = snapshot(h);
    h.advance(MINUTE_MS);
    const closeSecond = await h.act('qaLead', ids[1], 'closeNotEscalated', { comment: TEXTS.closeComment });
    expect(closeSecond.status, closeSecond.text).toBe(200);
    const opened = diffRefs(h, 'recurrenceCases', before.recurrenceCases).created;
    expect(opened).toHaveLength(1);
    expect(diffRefs(h, 'notifications', before.notifications).created.length).toBeGreaterThanOrEqual(1);
    expectEffectsCover(h, closeSecond, before);

    const record = h.repo.get('recurrenceCases', opened[0].id);
    const cause = { kind: 'evaluation_action', evaluationId: ids[1], evaluationAction: 'closeNotEscalated', actorUserId: h.accounts.qaLead.id };
    expect(record.createdCause).toEqual(cause);
    expect(record.statusHistory[0].cause).toEqual(cause);
  }, LONG);

  // @spec EVAL-CHECK-015
  it('answers a submission and a case-opening validation with data equal to GET /api/evaluations/:id for the same actor at the same storeRev', async () => {
    const h = await startNotifServer({ document: prepared.document });
    const { fixture } = prepared;
    const submitted = await submitRaw(h, highContent(fixture));
    expect(submitted.status, submitted.text).toBe(201);
    await expectDataIsRecordRead(h, 'qas', submitted, submitted.body.data.id);

    const ids = await twoSubmittedOneClosed(h, fixture);
    h.advance(MINUTE_MS);
    const closeSecond = await h.act('qaLead', ids[1], 'closeNotEscalated', { comment: TEXTS.closeComment });
    expect(closeSecond.status, closeSecond.text).toBe(200);
    expect(closeSecond.body.effects.created.some((ref) => ref.collection === 'recurrenceCases')).toBe(true);
    await expectDataIsRecordRead(h, 'qaLead', closeSecond, ids[1]);
  }, LONG);

  // @spec EVAL-COUNT-011
  it('passes RECUR the single action name assignToOperations for a bulkAssignToOperations item', async () => {
    const h = await startNotifServer({ document: prepared.document });
    const { fixture } = prepared;
    const blake = fixture.careNavigators.blake.id;
    const ids = [];
    // RF-03 (red_flag, medium): bulk review takes no High or Critical evaluation.
    for (let i = 0; i < 2; i += 1) {
      const res = await submitRaw(h, havenContent(fixture, { careNavigatorId: blake, flags: { 'RF-03': { ...RF03_SELECTION } } }));
      expect(res.status, res.text).toBe(201);
      ids.push(res.body.data.id);
    }
    const before = versionsOf(h, 'recurrenceCases');

    h.advance(MINUTE_MS);
    const items = ids.map((id) => ({ id, baseVersion: h.repo.get('evaluations', id).version }));
    const res = await (await h.as('qaLead')).bulk('evaluations', 'bulkAssignToOperations', {
      items,
      assignedOpsUserId: h.accounts.opsPersonnel.id,
      instructions: TEXTS.instructions,
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.data.results.map((r) => r.outcome)).toEqual(['applied', 'applied']);

    const opened = diffRefs(h, 'recurrenceCases', before).created;
    expect(opened).toHaveLength(1);
    const record = h.repo.get('recurrenceCases', opened[0].id);
    expect(record.careNavigatorId).toBe(blake);
    expect(record.createdCause).toEqual({ kind: 'evaluation_action', evaluationId: ids[1], evaluationAction: 'assignToOperations', actorUserId: h.accounts.qaLead.id });
  }, LONG);

  // @spec EVAL-IFACE-009
  it('leaves every evaluation unchanged when every registered job runs, RECUR included, and when a recurrence case action commits', async () => {
    const h = await startNotifServer({ document: prepared.document });
    const { fixture } = prepared;
    // Two counted RF-02 evaluations on Avery open a case; a third waits for review; a draft stays open.
    const counted = [];
    for (let i = 0; i < 2; i += 1) {
      const res = await submitRaw(h, highContent(fixture));
      expect(res.status, res.text).toBe(201);
      counted.push(res.body.data.id);
    }
    for (const id of counted) {
      h.advance(MINUTE_MS);
      const res = await h.act('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment });
      expect(res.status, res.text).toBe(200);
    }
    expect((await submitRaw(h, highContent(fixture))).status).toBe(201);
    await createDraft(h, fixture);
    const caseRecord = h.repo.list('recurrenceCases', {}).find((c) => c.careNavigatorId === fixture.careNavigators.avery.id);
    expect(caseRecord).toBeTruthy();

    const evaluationsBefore = h.repo.list('evaluations', { includeDeleted: true }).map(({ id, version, updatedAtIso }) => ({ id, version, updatedAtIso }));
    const sinceRev = h.repo.storeRev();
    const epoch = h.repo.storeEpoch();

    // A recurrence case action by the QA Lead.
    h.advance(MINUTE_MS);
    const caseAction = await (await h.as('qaLead')).action('recurrenceCases', caseRecord.id, 'logAction', { baseVersion: h.repo.get('recurrenceCases', caseRecord.id).version, note: CASE_NOTE });
    expect(caseAction.status, caseAction.text).toBe(200);

    // Every deadline passes, then every registered job runs once.
    h.advance(5 * 24 * HOUR_MS);
    const jobNames = h.runner.statuses().map((s) => s.name);
    expect(jobNames).toContain('recurrence.reconcile');
    expect(jobNames).toContain('sla.scan');
    for (const name of jobNames) await h.runner.run(name, { kind: 'manual' });
    expect(h.repo.storeRev()).toBeGreaterThan(sinceRev);

    const evaluationsAfter = h.repo.list('evaluations', { includeDeleted: true }).map(({ id, version, updatedAtIso }) => ({ id, version, updatedAtIso }));
    expect(evaluationsAfter).toEqual(evaluationsBefore);
    // The earlier sessions passed their absolute deadline with the clock: sign in again.
    const admin = await signIn(h, { email: h.accounts.admin.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    const changes = await admin.client.get(`/api/changes?epoch=${encodeURIComponent(epoch)}&sinceRev=${sinceRev}`);
    expect(changes.status, changes.text).toBe(200);
    expect(changes.body.data.changes.filter((c) => c.collection === 'evaluations')).toEqual([]);
  }, LONG);
});

afterAll(async () => {
  await closeAllTestServers();
});
