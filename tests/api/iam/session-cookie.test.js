// @vitest-environment node
// API tests for the session cookie and the session store behind it
// (sub-slice 2b; identity-access design: Sessions > Configuration, Session
// store, Health conditions; data-platform design: Two apps side by side,
// Test seams), against an in-process server assembled from the `data`
// component, the real IAM component, a stub MDATA and a stub NOTIF
// (tests/helpers/server/iam-session-server.js), on a temporary store with the manual
// clock.
//
// The store holds one active Administrator with a password. Sign-in is
// POST /api/auth/login from the Groundline Vite origin; the session cookie
// it sets is replayed by hand on later requests.
//
// Module contracts this file relies on (identity-access design, Code modules), each read in one place:
//   - createIamComponent({ env, fs }) builds IAM from the given environment
//     object and fs/promises-compatible adapter (iam-server.js passes them);
//   - the session cookie value is express-session's signed form
//     `s:<sid>.<signature>`, URL-encoded, with the cookie-signature HMAC:
//     base64 HMAC-SHA256 of the sid under the signing secret, padding removed;
//   - sessions.json sits beside data.json and holds the SHA-256 hex of the sid;
//   - the iam.sessions condition appears in GET /api/admin/health under
//     `conditions` with owner `IAM`.
// Test data only: every value below is fictional and no record holds PHI.

import { createHash, createHmac } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';

import { sendRequest } from '../../helpers/server/api-client.js';
import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import {
  getWithCookie,
  IAM_ADMIN,
  IAM_TEST_SECRET,
  IAM_TEST_SECRET_B,
  parseSetCookies,
  signIn,
  startIamSessionServer,
  unsignCookieValue,
} from '../../helpers/server/iam-session-server.js';

const COOKIE_NAME = 'groundline.sid';
const V1103_COOKIE = 'connect.sid';
const EIGHT_HOURS_S = 8 * 60 * 60;

const servers = [];

afterEach(async () => {
  await Promise.allSettled(servers.splice(0).map((s) => s.close()));
});

async function start(opts) {
  const server = await startIamSessionServer(opts);
  servers.push(server);
  return server;
}

function sessionCookieOf(res) {
  const cookies = parseSetCookies(res.headers).filter((c) => c.name === COOKIE_NAME);
  return cookies.length ? cookies[cookies.length - 1] : null;
}

function cookieHeader(cookie) {
  return `${cookie.name}=${cookie.value}`;
}

function signatureFor(sid, secret) {
  return createHmac('sha256', secret).update(sid).digest('base64').replace(/=+$/, '');
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

async function signedIn(server, options) {
  const res = await signIn(server.url, options);
  expect(res.status).toBe(200);
  const cookie = sessionCookieOf(res);
  expect(cookie).not.toBeNull();
  return { res, cookie, sid: unsignCookieValue(cookie.value).sid };
}

async function filesUnder(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch((error) =>
    error.code === 'ENOENT' ? [] : Promise.reject(error),
  );
  return entries.filter((e) => e.isFile()).map((e) => join(e.parentPath ?? e.path, e.name));
}

describe('cookie attributes at sign-in', () => {
  // @spec IAM-CONFIG-007, IAM-CONFIG-009, IAM-CONFIG-012, IAM-CONFIG-014, IAM-CONFIG-015, DATA-BUILD-004
  it('sets groundline.sid with HttpOnly, SameSite=Lax, Path=/, no Domain, no Secure and Max-Age=28800, measured from sign-in', async () => {
    const server = await start();
    server.clock.advance(5 * 60 * 1000);
    const { res, cookie } = await signedIn(server);

    const all = parseSetCookies(res.headers);
    expect(all.filter((c) => c.name === COOKIE_NAME)).toHaveLength(1);
    expect(all.some((c) => c.name === V1103_COOKIE)).toBe(false);

    expect(cookie.value.startsWith('s%3A')).toBe(true);
    expect(cookie.attrs.httponly).toBe(true);
    expect(String(cookie.attrs.samesite).toLowerCase()).toBe('lax');
    expect(cookie.attrs.path).toBe('/');
    expect(cookie.attrs.domain).toBeUndefined();
    expect(cookie.attrs.secure).toBeUndefined();
    expect(cookie.attrs['max-age']).toBe(String(EIGHT_HOURS_S));

    expect(res.body.data.session).toEqual({
      provider: 'local',
      absoluteExpiresAtIso: '2026-10-05T22:05:00.000Z',
      idleTimeoutMinutes: null,
      idleExpiresAtIso: null,
    });
  });

  // @spec IAM-CONFIG-012, IAM-CONFIG-014
  it('uses GL_SESSION_ABSOLUTE_HOURS for both the deadline and Max-Age', async () => {
    const server = await start({ env: { GL_SESSION_ABSOLUTE_HOURS: '2' } });
    const { res, cookie } = await signedIn(server);
    expect(cookie.attrs['max-age']).toBe('7200');
    expect(res.body.data.session.absoluteExpiresAtIso).toBe('2026-10-05T16:00:00.000Z');
  });
});

describe('absolute deadline', () => {
  // @spec IAM-CONFIG-013, IAM-CONFIG-012, IAM-CONFIG-015
  it('does not move the deadline after activity, applies no idle timeout, and expires the session at sign-in plus 8 hours', async () => {
    const server = await start();
    const { cookie } = await signedIn(server);

    server.clock.set('2026-10-05T16:00:00.000Z');
    const me = await getWithCookie(server.url, '/api/auth/me', { cookie: cookieHeader(cookie) });
    expect(me.status).toBe(200);
    expect(me.body.data.user.id).toBe(IAM_ADMIN.id);
    expect(me.body.data.session.absoluteExpiresAtIso).toBe('2026-10-05T22:00:00.000Z');
    expect(me.body.data.session.idleTimeoutMinutes).toBeNull();
    expect(me.body.data.session.idleExpiresAtIso).toBeNull();
    const refreshed = sessionCookieOf(me);
    if (refreshed) {
      expect(unsignCookieValue(refreshed.value).sid).toBe(unsignCookieValue(cookie.value).sid);
      const maxAge = Number(refreshed.attrs['max-age']);
      expect(maxAge).toBeGreaterThanOrEqual(1);
      expect(maxAge).toBeLessThanOrEqual(6 * 60 * 60);
    }

    // Six hours without a request: still signed in, deadline unchanged.
    server.clock.set('2026-10-05T21:59:59.000Z');
    const late = await getWithCookie(server.url, '/api/auth/me', { cookie: cookieHeader(cookie) });
    expect(late.status).toBe(200);
    expect(late.body.data.session.absoluteExpiresAtIso).toBe('2026-10-05T22:00:00.000Z');

    server.clock.set('2026-10-05T22:00:01.000Z');
    const expired = await getWithCookie(server.url, '/api/auth/me', { cookie: cookieHeader(cookie) });
    expectErrorEnvelope(expired, { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'expired' } });
  });
});

describe('secret rotation', () => {
  // @spec IAM-CONFIG-004, IAM-CONFIG-005
  it('verifies a cookie signed with any listed secret and signs new cookies with the first', async () => {
    const first = await start({ env: { GL_SESSION_SECRET: IAM_TEST_SECRET_B } });
    const old = await signedIn(first);
    expect(unsignCookieValue(old.cookie.value).signature).toBe(signatureFor(old.sid, IAM_TEST_SECRET_B));
    await first.close({ keepDir: true });

    const second = await start({
      dir: first.temp,
      env: { GL_SESSION_SECRET: `${IAM_TEST_SECRET},${IAM_TEST_SECRET_B}` },
      clock: createManualClock('2026-10-05T14:10:00.000Z'),
    });
    const me = await getWithCookie(second.url, '/api/auth/me', { cookie: cookieHeader(old.cookie) });
    expect(me.status).toBe(200);
    expect(me.body.data.user.id).toBe(IAM_ADMIN.id);

    const fresh = await signedIn(second);
    const { signature } = unsignCookieValue(fresh.cookie.value);
    expect(signature).toBe(signatureFor(fresh.sid, IAM_TEST_SECRET));
    expect(signature).not.toBe(signatureFor(fresh.sid, IAM_TEST_SECRET_B));
    const freshMe = await getWithCookie(second.url, '/api/auth/me', { cookie: cookieHeader(fresh.cookie) });
    expect(freshMe.status).toBe(200);
  });

  // @spec IAM-CONFIG-005
  it('rejects a cookie signed with a secret that is no longer listed', async () => {
    const first = await start({ env: { GL_SESSION_SECRET: IAM_TEST_SECRET_B } });
    const old = await signedIn(first);
    await first.close({ keepDir: true });

    const second = await start({ dir: first.temp, env: { GL_SESSION_SECRET: IAM_TEST_SECRET } });
    const me = await getWithCookie(second.url, '/api/auth/me', { cookie: cookieHeader(old.cookie) });
    expectErrorEnvelope(me, { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'missing' } });
  });
});

describe('session store across restarts', () => {
  // @spec IAM-STORE-003, IAM-STORE-001
  it('keeps GET /api/auth/me at 200 after a restart on the same directory', async () => {
    const first = await start();
    const { cookie } = await signedIn(first);
    await first.close({ keepDir: true });
    expect(await readdir(first.dir)).toContain('sessions.json');

    const second = await start({ dir: first.temp, clock: createManualClock('2026-10-05T14:30:00.000Z') });
    const me = await getWithCookie(second.url, '/api/auth/me', { cookie: cookieHeader(cookie) });
    expect(me.status).toBe(200);
    expect(me.body.data.user.id).toBe(IAM_ADMIN.id);
    expect(me.body.data.session.absoluteExpiresAtIso).toBe('2026-10-05T22:00:00.000Z');
  });

  // @spec IAM-STORE-002, IAM-STORE-004
  it('keeps session material out of data.json and every backup', async () => {
    const server = await start();
    const { sid } = await signedIn(server, { userAgent: 'GroundlineTest/UA-marker-7731' });
    const run = await server.runner.run('store.backup', { kind: 'manual' });
    expect(run).toBeTruthy();

    const sidHash = sha256Hex(sid);
    const sessionsText = await readFile(join(server.dir, 'sessions.json'), 'utf8');
    expect(sessionsText).toContain(sidHash);
    expect(sessionsText).not.toContain(sid);

    const dataText = await readFile(server.dataPath, 'utf8');
    const backupFiles = await filesUnder(join(server.dir, 'backups'));
    expect(backupFiles.some((p) => /[\\/]data-\d{8}T\d{6}Z-[a-z]+\.json$/.test(p))).toBe(true);
    expect(backupFiles.some((p) => /[\\/]sessions[^\\/]*$/.test(p))).toBe(false);
    for (const [label, text] of [['data.json', dataText], ...(await Promise.all(backupFiles.map(async (p) => [p, await readFile(p, 'utf8')])))]) {
      expect(text, label).not.toContain(sidHash);
      expect(text, label).not.toContain(sid);
      expect(text, label).not.toContain('UA-marker-7731');
      expect(text, label).not.toContain('lastActivityAtIso');
      expect(text, label).not.toContain('absoluteExpiresAtIso');
    }
  });
});

describe('session file write failure', () => {
  // @spec IAM-STORE-014, IAM-STORE-015, IAM-BOOT-007
  it('signs the user in although the session-file write fails, and reports it in the iam.sessions condition', async () => {
    const fs = createFaultyFs({ fail: { rename: { code: 'ENOSPC', times: 1, match: (p) => String(p).includes('sessions.json.tmp') } } });
    const server = await start({ fs });
    const { res, cookie } = await signedIn(server);
    expect(res.body.data.user.id).toBe(IAM_ADMIN.id);
    expect(fs.failures).toBe(1);

    const me = await getWithCookie(server.url, '/api/auth/me', { cookie: cookieHeader(cookie) });
    expect(me.status).toBe(200);

    const panel = await getWithCookie(server.url, '/api/admin/health', { cookie: cookieHeader(cookie), expectedUserId: IAM_ADMIN.id });
    expect(panel.status).toBe(200);
    const condition = panel.body.conditions.find((c) => c.name === 'iam.sessions');
    expect(condition).toMatchObject({ name: 'iam.sessions', owner: 'IAM', degraded: true });
    expect(condition.details).toMatchObject({ resetAtStartup: false, droppedRecords: 0, failedWrites: 1 });

    const health = await sendRequest(server.url, 'GET', '/api/health');
    expect(health.body.status).toBe('degraded');

    // A later successful sessions-file write clears `degraded`; the count of failed writes stays.
    const second = await signedIn(server);
    expect(second.res.status).toBe(200);
    expect(fs.failures).toBe(1);
    const recovered = await getWithCookie(server.url, '/api/admin/health', { cookie: cookieHeader(cookie), expectedUserId: IAM_ADMIN.id });
    expect(recovered.status).toBe(200);
    const after = recovered.body.conditions.find((c) => c.name === 'iam.sessions');
    expect(after).toMatchObject({ name: 'iam.sessions', owner: 'IAM', degraded: false });
    expect(after.details).toMatchObject({ resetAtStartup: false, droppedRecords: 0, failedWrites: 1 });
    expect((await sendRequest(server.url, 'GET', '/api/health')).body.status).toBe('ok');
  });
});

describe('the issued session cookie over HTTPS settings', () => {
  // @spec IAM-CONFIG-008, IAM-CONFIG-010
  it.each([
    ['GL_HTTPS=1', { GL_HTTPS: '1' }],
    ['NODE_ENV=production', { NODE_ENV: 'production' }],
  ])('issues __Host-groundline.sid with the Secure attribute under %s, and no groundline.sid cookie', async (label, env) => {
    const server = await start({ env });
    const res = await signIn(server.url);
    expect(res.status).toBe(200);

    const cookies = parseSetCookies(res.headers);
    const hostCookies = cookies.filter((c) => c.name === '__Host-groundline.sid');
    expect(hostCookies).toHaveLength(1);
    expect(hostCookies[0].value).not.toBe('');
    expect(hostCookies[0].attrs.secure).toBe(true);
    expect(hostCookies[0].attrs.path).toBe('/');
    expect(hostCookies[0].attrs).not.toHaveProperty('domain');
    expect(cookies.filter((c) => c.name === COOKIE_NAME)).toEqual([]);
  });

  // @spec IAM-CONFIG-008, IAM-CONFIG-010
  it('issues groundline.sid without the Secure attribute on http localhost (control)', async () => {
    const server = await start();
    const res = await signIn(server.url);
    const cookie = sessionCookieOf(res);
    expect(cookie).not.toBeNull();
    expect(cookie.attrs).not.toHaveProperty('secure');
    expect(parseSetCookies(res.headers).filter((c) => c.name === '__Host-groundline.sid')).toEqual([]);
  });
});

describe('allowed origins default', () => {
  // @spec IAM-CONFIG-016
  it('accepts sign-in from the Groundline origins and rejects the V1.103 origins while GL_ALLOWED_ORIGINS is unset', async () => {
    const server = await start();
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:3001', 'http://127.0.0.1:3001']) {
      const res = await signIn(server.url, { origin });
      expectErrorEnvelope(res, { status: 403, code: 'ORIGIN_REJECTED' });
      expect(sessionCookieOf(res)).toBeNull();
    }
    const ok = await signIn(server.url, { origin: 'http://127.0.0.1:5174' });
    expect(ok.status).toBe(200);
    expect(sessionCookieOf(ok)).not.toBeNull();
  });
});
