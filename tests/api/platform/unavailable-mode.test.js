// @vitest-environment node
// Unavailable mode over HTTP: a missing or corrupt store (or any blocking
// startup finding) keeps the process up, GET /api/health answers
// `unavailable` with the reason, and every other endpoint, sign-in included,
// answers 503 STORE_UNAVAILABLE with the same message with every file path
// left out (DATA-START-012, DATA-API-030): GET /api/health and the log name
// the store path, error responses never do. The store file is never created,
// and every message that names a store script starts its sentence with "Stop
// the server".
//
// The spec quotes commands in backticks; the tests compare messages with the
// backticks removed, so either rendering passes.

import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApiClient } from '../../helpers/server/api-client.js';
import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { buildDocument, corruptDocument, TEST_USER } from '../../helpers/server/record-builders.js';
import { makeTempStoreDir, writeSiblingFile, writeStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, CORRUPT_STORE_TEXT, startTestServer, TEST_ORIGIN } from '../../helpers/server/test-server.js';

const SOME_WIDGET_ID = 'WID-01JA4M2Q7X9K3T5V8B0C6D1E2F';
const STORE_SCRIPT_RE = /npm run (seed|store:migrate|store:restore)\b/;

const temps = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await closeAllTestServers();
  while (temps.length > 0) await temps.pop().cleanup();
});

function stripBackticks(text) {
  return String(text).replaceAll('`', '');
}

function missingStoreMessage(dataPath) {
  return `No data store at ${dataPath}. Stop the server, then run npm run seed to create the pilot store.`;
}

/** The missing-store message the 503 responses carry: the same instruction, no file path. */
const MISSING_STORE_DISPLAY_MESSAGE = 'No data store was found. Stop the server, then run npm run seed to create the pilot store.';

/** Asserts that an error message names neither the store directory nor the store path. */
function expectNoStorePath(message, server) {
  expect(message).not.toContain(server.dataPath);
  expect(message).not.toContain(server.dir);
}

/** Sentences of a message; a path's dots do not end a sentence because no space follows them. */
function sentencesOf(message) {
  return stripBackticks(message)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function anonymous(server) {
  return createApiClient(server.url, { origin: TEST_ORIGIN });
}

async function healthOf(server) {
  const res = await anonymous(server).get('/api/health');
  return res.body;
}

/** Starts a test server on a store directory the test prepared itself. */
function startInDir(temp, opts = {}) {
  return startTestServer({
    ...opts,
    store: 'missing',
    siblingFiles: {},
    config: { dataPath: temp.dataPath, storeDir: temp.dir, ...(opts.config ?? {}) },
  });
}

/** A corrupt store with two parsable backups and a newer one that does not parse. */
async function corruptStoreWithBackups() {
  const temp = await makeTempStoreDir();
  temps.push(temp);
  await writeStoreFile(temp.dataPath, CORRUPT_STORE_TEXT);
  await writeSiblingFile(temp.dataPath, 'fixture.json', { ok: true });
  await mkdir(temp.backupsDir, { recursive: true });
  const valid = JSON.stringify(buildDocument(), null, 2);
  await writeFile(join(temp.backupsDir, 'data-20261001T120000Z-startup.json'), valid, 'utf8');
  await writeFile(join(temp.backupsDir, 'data-20261003T120000Z-interval.json'), valid, 'utf8');
  await writeFile(join(temp.backupsDir, 'data-20261004T120000Z-interval.json'), CORRUPT_STORE_TEXT, 'utf8');
  return temp;
}

const ENDPOINTS = [
  ['GET a collection', (s) => s.api.get('/api/widgets')],
  ['GET a record', (s) => s.api.get(`/api/widgets/${SOME_WIDGET_ID}`)],
  ['POST a create', (s) => s.api.create('widgets', { code: 'W100', name: 'Refused widget' })],
  ['POST a record action', (s) => s.api.action('widgets', SOME_WIDGET_ID, 'update', { baseVersion: 1, name: 'Refused' })],
  ['POST a bulk action', (s) => s.api.bulk('widgets', 'bulkTagAll', { items: [{ id: SOME_WIDGET_ID, baseVersion: 1 }], tag: 'refused' })],
  ['POST a query', (s) => s.api.query('widgets', 'preview', { code: 'W100', name: 'Preview' })],
  ['POST sign-in', (s) => anonymous(s).raw('POST', '/api/auth/login', { body: { email: 'test.qas@example.test', password: 'not-a-real-password' } })],
  ['GET the signed-in user', (s) => anonymous(s).get('/api/auth/me')],
  ['GET without a session', (s) => anonymous(s).get('/api/widgets')],
  ['GET administrator health', (s) => s.api.get('/api/admin/health')],
  ['GET jobs', (s) => s.api.get('/api/jobs')],
  ['POST a job run', (s) => s.api.post('/api/jobs/fixture.tick/actions/run', {})],
  ['GET changes', (s) => s.api.get('/api/changes')],
  ['GET an unknown API path', (s) => s.api.get('/api/not-a-route')],
];

describe('missing store', () => {
  // @spec DATA-START-002, DATA-START-011
  it('reports unavailable with the missing-store message on GET /api/health', async () => {
    const server = await startTestServer({ store: 'missing' });
    const health = await healthOf(server);
    expect(Object.keys(health).sort()).toEqual(['appVersion', 'reason', 'status']);
    expect(health.status).toBe('unavailable');
    expect(stripBackticks(health.reason)).toBe(missingStoreMessage(server.dataPath));
  });

  // @spec DATA-START-012
  it.each(ENDPOINTS)('answers %s with 503 STORE_UNAVAILABLE carrying the same message without the store path', async (_label, send) => {
    const server = await startTestServer({ store: 'missing' });
    const { reason } = await healthOf(server);
    expect(stripBackticks(reason)).toBe(missingStoreMessage(server.dataPath));
    const res = await send(server);
    const error = expectErrorEnvelope(res, { status: 503, code: 'STORE_UNAVAILABLE' });
    expect(stripBackticks(error.message)).toBe(MISSING_STORE_DISPLAY_MESSAGE);
    expectNoStorePath(error.message, server);
    expect(error.details).toHaveProperty('reason');
  });

  // @spec DATA-START-012
  it('answers the live event stream with 503 STORE_UNAVAILABLE', async () => {
    const server = await startTestServer({ store: 'missing' });
    const { reason } = await healthOf(server);
    const stream = await server.events(TEST_USER.admin.id);
    stream.close();
    const error = expectErrorEnvelope(stream.response, { status: 503, code: 'STORE_UNAVAILABLE' });
    expect(stripBackticks(reason)).toBe(missingStoreMessage(server.dataPath));
    expect(stripBackticks(error.message)).toBe(MISSING_STORE_DISPLAY_MESSAGE);
    expectNoStorePath(error.message, server);
  });

  // @spec DATA-START-003
  it('never creates the store file', async () => {
    const server = await startTestServer({ store: 'missing' });
    expect(existsSync(server.dataPath)).toBe(false);
    for (const [, send] of ENDPOINTS) await send(server);
    await healthOf(server);
    expect(existsSync(server.dataPath)).toBe(false);
    const entries = await readdir(server.dir);
    expect(entries.filter((name) => name === 'data.json' || name.startsWith('data.json.tmp-'))).toEqual([]);
  });

  // @spec DATA-START-010
  it('keeps the process and the listener running in unavailable mode', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    const server = await startTestServer({ store: 'missing' });
    for (let i = 0; i < 3; i += 1) {
      for (const [, send] of ENDPOINTS) expect((await send(server)).status).toBe(503);
    }
    await new Promise((r) => setTimeout(r, 50));
    expect(exit).not.toHaveBeenCalled();
    expect((await healthOf(server)).status).toBe('unavailable');
  });
});

describe('corrupt store', () => {
  // @spec DATA-START-004, DATA-START-011
  it('reports unavailable with a reason that names the newest backup that parses', async () => {
    const temp = await corruptStoreWithBackups();
    const server = await startInDir(temp);
    const health = await healthOf(server);
    expect(health.status).toBe('unavailable');
    expect(health.reason).toContain('data-20261003T120000Z-interval.json');
    expect(health.reason).not.toContain('data-20261004T120000Z-interval.json');
    expect(health.reason).not.toContain('data-20261001T120000Z-startup.json');
  });

  // @spec DATA-START-004
  it('stays unavailable when no backup parses', async () => {
    const server = await startTestServer({ store: 'corrupt' });
    const health = await healthOf(server);
    expect(health.status).toBe('unavailable');
    expect(typeof health.reason).toBe('string');
    expect(health.reason.length).toBeGreaterThan(0);
  });

  // @spec DATA-START-012
  it('answers a create and sign-in with 503 STORE_UNAVAILABLE carrying the corrupt-store reason without a file path', async () => {
    const temp = await corruptStoreWithBackups();
    const server = await startInDir(temp);
    const { reason } = await healthOf(server);
    expect(reason).toContain(temp.dataPath);
    const messages = [];
    for (const send of [
      (s) => s.api.create('widgets', { code: 'W101', name: 'Refused widget' }),
      (s) => anonymous(s).raw('POST', '/api/auth/login', { body: { email: 'test.qas@example.test', password: 'not-a-real-password' } }),
    ]) {
      const error = expectErrorEnvelope(await send(server), { status: 503, code: 'STORE_UNAVAILABLE' });
      expect(error.message).toContain('data-20261003T120000Z-interval.json');
      expect(stripBackticks(error.message)).toContain('Stop the server, then run npm run store:restore -- data-20261003T120000Z-interval.json');
      expectNoStorePath(error.message, { dataPath: temp.dataPath, dir: temp.dir });
      messages.push(error.message);
    }
    expect(messages[1]).toBe(messages[0]);
    expect(await readFile(temp.dataPath, 'utf8')).toBe(CORRUPT_STORE_TEXT);
  });
});

describe('other unavailable reasons', () => {
  // @spec DATA-START-011, DATA-START-012
  it.each([
    ['an older schemaVersion', () => corruptDocument('oldSchema'), 'Stop the server, then run npm run seed -- --force'],
    ['a newer schemaVersion', () => corruptDocument('newSchema'), 'Data was written by a newer Groundline'],
  ])('reports %s on GET /api/health and on every other endpoint', async (_label, build, expected) => {
    const server = await startTestServer({ store: build() });
    const health = await healthOf(server);
    expect(health.status).toBe('unavailable');
    expect(stripBackticks(health.reason)).toContain(expected);
    const error = expectErrorEnvelope(await server.api.create('widgets', { code: 'W102', name: 'Refused' }), {
      status: 503,
      code: 'STORE_UNAVAILABLE',
    });
    expect(stripBackticks(error.message)).toContain(expected);
    expectNoStorePath(error.message, server);
  });
});

describe('operator messages', () => {
  // @spec DATA-LOCK-007
  it('starts every sentence that names a store script command with "Stop the server"', async () => {
    const reasons = [];
    const missing = await startTestServer({ store: 'missing' });
    reasons.push((await healthOf(missing)).reason);
    const old = await startTestServer({ store: corruptDocument('oldSchema') });
    reasons.push((await healthOf(old)).reason);
    const corrupt = await startInDir(await corruptStoreWithBackups());
    reasons.push((await healthOf(corrupt)).reason);

    const naming = reasons.flatMap(sentencesOf).filter((sentence) => STORE_SCRIPT_RE.test(sentence));
    expect(naming.length).toBeGreaterThanOrEqual(2);
    for (const sentence of naming) expect(sentence.startsWith('Stop the server')).toBe(true);
  });
});
