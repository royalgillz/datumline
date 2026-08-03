// @vitest-environment node
//
// The live hub's session delivery (sub-slice 2b on DATA's side;
// data-platform design: Live Updates, Session events and stream closing;
// Module Map `server/live/sse.js` (session delivery): sendToUser and
// closeStreams, reaching components as `services.live`).
//
//   - sendToUser(userId, event) sends one event to every open stream of that
//     user, in every session, and to no other stream;
//   - closeStreams({ userId }) closes every open stream of that user, and
//     closeStreams({ sessionId }) every open stream of that one session;
//   - each stream keeps the userId and sessionId of the session Actor that
//     opened it; neither function writes to the store, and a user or session
//     with no open stream is a no-op.
//
// The assembly is the data component, a stub IAM whose session middleware
// takes the session ID from the X-Test-Session header (so one user can hold
// two sessions), the stub NOTIF, the fixture component and the `hubprobe`
// test component, whose route builder keeps `services.live`.
//
// Module contract this file relies on (the design names the functions and
// their recipients but not the shape of `event`, so this header fixes it):
//   - `event` is { event: <SSE event name>, data: <payload> }, written to
//     each stream as `event: <name>` with `data: <JSON payload>`.
// Test data only: no record holds PHI.

import http from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { TEST_USER } from '../../helpers/server/record-builders.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';

const QAS = TEST_USER.qas;
const LEAD = TEST_USER.qaLead;
const SESSION_HEADER = 'X-Test-Session';
const EVENT_WAIT_MS = 3000;
const CLOSE_WAIT_MS = 2000;

const openStreams = [];

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  await closeAllTestServers();
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Stub IAM whose actors carry the session ID sent in X-Test-Session. */
function createSessionStubIam() {
  const stub = createStubIam();
  const withSession = (middleware) => (req, res, next) =>
    middleware(req, res, (error) => {
      const sessionId = req.get(SESSION_HEADER);
      if (!error && req.actor && sessionId) req.actor = { ...req.actor, sessionId };
      next(error);
    });
  const component = {
    key: 'iam',
    register(platform) {
      stub.component.register({
        ...platform,
        provide: (name, fn) => platform.provide(name, name === 'iam.sessionMiddleware' ? withSession(fn) : fn),
      });
    },
  };
  return { ...stub, component };
}

/** The `hubprobe` test component: keeps the live hub its route builder receives. */
function createHubProbe() {
  const probe = { live: null };
  probe.component = {
    key: 'hubprobe',
    register(platform) {
      platform.routes((router, services) => {
        probe.live = services.live;
      });
    },
  };
  return probe;
}

async function start() {
  const iam = createSessionStubIam();
  const notify = createStubNotify();
  const fixture = createFixtureComponent();
  const probe = createHubProbe();
  const server = await startTestServer({
    iam,
    notify,
    fixture,
    components: [dataComponent, iam.component, notify.component, fixture, probe.component],
  });
  expect(probe.live, 'the route builder received services.live').toBeTruthy();
  return { server, hub: probe.live };
}

async function open(server, user, sessionId) {
  const stream = await server.events(user.id, { headers: { [SESSION_HEADER]: sessionId } });
  openStreams.push(stream);
  expect(stream.response.status).toBe(200);
  return stream;
}

function sessionPayloads(stream) {
  return stream.events.filter((e) => e.event === 'session').map((e) => e.data);
}

/** Asserts the stream is still open: a heartbeat arrives after a short wait. */
async function expectStreamOpen(stream, waitMs = 250) {
  await sleep(waitMs);
  const from = stream.events.length;
  const heartbeat = await stream.waitFor((e, i) => i >= from && e.event === 'heartbeat', EVENT_WAIT_MS);
  expect(heartbeat.event).toBe('heartbeat');
}

/** Asserts the server closes the stream within `timeoutMs`. */
async function expectStreamClosed(stream, timeoutMs = CLOSE_WAIT_MS) {
  let message = null;
  try {
    await stream.waitFor(() => false, timeoutMs);
  } catch (error) {
    message = error.message;
  }
  expect(message).toMatch(/closed before/);
}

describe('sendToUser', () => {
  // @spec DATA-LIVE-040
  it('sends the event to every open stream of the user, in every session, and to no other stream', async () => {
    const { server, hub } = await start();
    const tabOne = await open(server, QAS, 'S-QAS-1');
    const tabTwo = await open(server, QAS, 'S-QAS-2');
    const other = await open(server, LEAD, 'S-LEAD-1');
    const revBefore = await server.repo.storeRev();

    await hub.sendToUser(QAS.id, { event: 'session', data: { reason: 'role_changed' } });

    for (const stream of [tabOne, tabTwo]) {
      const event = await stream.next('session', EVENT_WAIT_MS);
      expect(event.data).toEqual({ reason: 'role_changed' });
    }
    await expectStreamOpen(other);
    expect(sessionPayloads(other)).toEqual([]);
    expect(sessionPayloads(tabOne)).toEqual([{ reason: 'role_changed' }]);
    expect(sessionPayloads(tabTwo)).toEqual([{ reason: 'role_changed' }]);

    // The streams stay open, and nothing was written to the store.
    await expectStreamOpen(tabOne);
    expect(await server.repo.storeRev()).toBe(revBefore);
  });

  // @spec DATA-LIVE-040
  it('is a no-op for a user with no open stream', async () => {
    const { server, hub } = await start();
    const stream = await open(server, LEAD, 'S-LEAD-1');
    await hub.sendToUser(QAS.id, { event: 'session', data: { reason: 'signed_out' } });
    await expectStreamOpen(stream);
    expect(sessionPayloads(stream)).toEqual([]);
  });
});

describe('the connection of a closed stream', () => {
  /** GET through `agent`; resolves to the response once its headers arrive. */
  function getVia(agent, url, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = http.get(url, { agent, headers }, resolve);
      req.on('error', reject);
    });
  }

  // Vite's development proxy forwards the client's Connection header over a
  // keep-alive agent (vite.web.config.js); the API test SSE client opens its
  // stream with Connection: close. A stream response that forced
  // Connection: keep-alive let the agent send the next request on a
  // connection the server's parser had closed, which answered 400.
  // @spec DATA-LIVE-042
  it('answers a stream opened with Connection: close with Connection: close, so a pooling client sends its next request on a new connection after the stream closes', async () => {
    const { server, hub } = await start();
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const stream = await getVia(agent, `${server.url}/api/events?expectedUserId=${QAS.id}`, {
        Accept: 'text/event-stream',
        'X-Test-User': QAS.id,
        [SESSION_HEADER]: 'S-QAS-1',
        Connection: 'close',
      });
      expect(stream.statusCode).toBe(200);
      expect(stream.headers.connection).toBe('close');
      const ended = new Promise((resolve) => stream.on('end', resolve));
      stream.resume();

      await hub.closeStreams({ sessionId: 'S-QAS-1' });
      await ended;

      for (let i = 0; i < 3; i += 1) {
        const next = await getVia(agent, `${server.url}/api/health`);
        next.resume();
        expect(next.statusCode, `request ${i + 1} after the stream closed`).toBe(200);
      }
    } finally {
      agent.destroy();
    }
  });
});

describe('closeStreams', () => {
  // @spec DATA-LIVE-041
  it('closes only the streams of one session with { sessionId }, then every stream of the user with { userId }', async () => {
    const { server, hub } = await start();
    const first = await open(server, QAS, 'S-QAS-1');
    const second = await open(server, QAS, 'S-QAS-2');
    const other = await open(server, LEAD, 'S-LEAD-1');
    const revBefore = await server.repo.storeRev();

    await hub.closeStreams({ sessionId: 'S-QAS-1' });
    await expectStreamClosed(first);
    await expectStreamOpen(second);
    await expectStreamOpen(other);

    await hub.closeStreams({ userId: QAS.id });
    await expectStreamClosed(second);
    await expectStreamOpen(other);

    expect(hub.connectionCount()).toBe(1);
    expect(await server.repo.storeRev()).toBe(revBefore);
  });

  // @spec DATA-LIVE-041
  it('is a no-op for a user or session with no open stream', async () => {
    const { server, hub } = await start();
    const stream = await open(server, LEAD, 'S-LEAD-1');
    await hub.closeStreams({ userId: QAS.id });
    await hub.closeStreams({ sessionId: 'S-UNKNOWN' });
    await expectStreamOpen(stream);
    expect(hub.connectionCount()).toBe(1);
  });
});
